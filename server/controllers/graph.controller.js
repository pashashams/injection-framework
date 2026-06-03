import { v4 as uuid } from "uuid";
import { getSession, verifyConnectivity, toNumber } from "../neo4j.js";
import { HEAD_IDS, HEAD_ANGLES } from "../../src/graph-seed-data.js";
import { writeAudit } from "../lib/audit.js";

/* Relationship types the client is allowed to create. Anything else is rejected.
   This is the ONLY place a relationship type is interpolated into Cypher, and it
   is validated against this list first — never taken raw from the request.

   - TREE types build the radial parent→child hierarchy the layout draws.
   - CROSS types are semantic links between any two nodes (rendered as soft
     connector lines / surfaced in the popover's "connected nodes"). */
const TREE_REL_TYPES = ["HAS_HEAD", "HAS_BRANCH"];
const CROSS_REL_TYPES = ["RELATED_TO", "DEPENDS_ON", "INFLUENCES", "CONTRIBUTES_TO"];
export const ALLOWED_REL_TYPES = [...TREE_REL_TYPES, ...CROSS_REL_TYPES];

/* coalesce-not-deleted predicates, reused across read queries. */
const NODE_LIVE = "coalesce(%.isDeleted, false) = false";
const liveNode = (v) => NODE_LIVE.replace("%", v);

/* ---- shaping helpers ---------------------------------------------------- */

function parseMetadata(v) {
  if (!v) return {};
  try { return typeof v === "string" ? JSON.parse(v) : v; } catch { return {}; }
}

/* Shape a raw Neo4j node's properties into the frontend node object.
   New fields (subtitle, content, tags, sources, slug, metadata, audit) are
   additive — older nodes without them simply get empty defaults, so existing
   rendering is unaffected.

   BILINGUAL: every editable display field also has a Persian (`*Fa`) and English
   (`*En`) variant. These are returned RAW from Neo4j (empty string / [] when not
   yet present) — no legacy fallback is applied here, so this shape is a faithful
   mirror of what is persisted. Display-time fallback (Fa↔En↔legacy) lives in the
   frontend `loc()` resolver, keeping Neo4j the single source of truth. The legacy
   single-language fields (title, description, …) are kept untouched for backward
   compatibility until the app is fully migrated. */
function shapeNode(props) {
  return {
    id: props.id,
    // ---- legacy single-language fields (kept for backward compatibility) ----
    title: props.title,
    subtitle: props.subtitle || "",
    category: props.category,
    type: props.type,
    description: props.description,
    whyItMatters: props.whyItMatters,
    content: props.content || "",
    examples: Array.isArray(props.examples) ? props.examples : [],
    tags: Array.isArray(props.tags) ? props.tags : [],
    sources: Array.isArray(props.sources) ? props.sources : [],
    // ---- bilingual fields (additive; empty until migrated/edited) ----
    titleFa: props.titleFa || "",
    titleEn: props.titleEn || "",
    subtitleFa: props.subtitleFa || "",
    subtitleEn: props.subtitleEn || "",
    descriptionFa: props.descriptionFa || "",
    descriptionEn: props.descriptionEn || "",
    contentFa: props.contentFa || "",
    contentEn: props.contentEn || "",
    whyItMattersFa: props.whyItMattersFa || "",
    whyItMattersEn: props.whyItMattersEn || "",
    tagsFa: Array.isArray(props.tagsFa) ? props.tagsFa : [],
    tagsEn: Array.isArray(props.tagsEn) ? props.tagsEn : [],
    sourcesFa: Array.isArray(props.sourcesFa) ? props.sourcesFa : [],
    sourcesEn: Array.isArray(props.sourcesEn) ? props.sourcesEn : [],
    examplesFa: Array.isArray(props.examplesFa) ? props.examplesFa : [],
    examplesEn: Array.isArray(props.examplesEn) ? props.examplesEn : [],
    // ---- translation bookkeeping ----
    translationStatus: props.translationStatus || "",
    translationUpdatedAt: props.translationUpdatedAt || null,
    translatedFrom: props.translatedFrom || null,
    manuallyEditedLocales: Array.isArray(props.manuallyEditedLocales) ? props.manuallyEditedLocales : [],
    slug: props.slug || props.id,
    metadata: parseMetadata(props.metadata),
    createdAt: props.createdAt || null,
    updatedAt: props.updatedAt || null,
    createdBy: props.createdBy || null,
    updatedBy: props.updatedBy || null,
  };
}

/* `type` (relType) is an internal enum (HAS_HEAD, RELATED_TO, …) — it is NEVER
   display text and is NEVER translated. Only the human-facing label/description
   get bilingual variants. */
function shapeRel(props, source, target, relType) {
  return {
    id: props.id,
    source,
    target,
    type: relType,
    label: props.label || "",
    labelFa: props.labelFa || "",
    labelEn: props.labelEn || "",
    descriptionFa: props.descriptionFa || "",
    descriptionEn: props.descriptionEn || "",
    direction: props.direction || "out",
    weight: props.weight == null ? 1 : toNumber(props.weight),
    order: props.order == null ? 0 : toNumber(props.order),
  };
}

function slugify(s) {
  return String(s || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/* Build the actor object for the audit log from the authenticated request. */
function actorOf(req) {
  return { id: req.user?.id || "unknown", role: req.user?.role || "unknown" };
}

/* =========================================================================
   READS  (public, soft-delete aware)
   ========================================================================= */

/* GET /api/health */
export async function health(req, res) {
  try {
    await verifyConnectivity();
    res.json({ status: "ok", database: "connected" });
  } catch (err) {
    console.error("[health] database not reachable:", err.message);
    res.status(503).json({ status: "ok", database: "disconnected" });
  }
}

/* GET /api/graph
   Returns the whole graph as a keyed-by-id object (tree, via HAS_HEAD/HAS_BRANCH),
   plus `links` (semantic cross-links), head ids and angles. Soft-deleted nodes
   and relationships are excluded so viewers only ever see live data. */
export async function getGraph(req, res) {
  const session = getSession();
  try {
    const result = await session.run(
      `
      MATCH (n:GraphNode)
      WHERE ${liveNode("n")}
      OPTIONAL MATCH (n)-[r:HAS_HEAD|HAS_BRANCH]->(c:GraphNode)
      WHERE coalesce(r.isDeleted, false) = false AND ${liveNode("c")}
      WITH n, c, r
      ORDER BY r.order ASC
      WITH n, collect(c.id) AS children
      RETURN n AS node, children
      `
    );

    const data = {};
    for (const record of result.records) {
      const props = record.get("node").properties;
      const children = record.get("children").filter((id) => id != null);
      const node = shapeNode(props);
      if (children.length) node.children = children;
      data[node.id] = node;
    }

    // Semantic cross-links (not part of the tree) — drawn as soft connectors.
    const linkResult = await session.run(
      `
      MATCH (s:GraphNode)-[r:RELATED_TO|DEPENDS_ON|INFLUENCES|CONTRIBUTES_TO]->(t:GraphNode)
      WHERE coalesce(r.isDeleted, false) = false AND ${liveNode("s")} AND ${liveNode("t")}
      RETURN s.id AS source, t.id AS target, type(r) AS relType, r AS rel
      `
    );
    const links = linkResult.records.map((rec) =>
      shapeRel(rec.get("rel").properties, rec.get("source"), rec.get("target"), rec.get("relType"))
    );

    const headIds = data.framework?.children?.length ? data.framework.children : HEAD_IDS;
    res.json({ data, links, headIds, headAngles: HEAD_ANGLES });
  } catch (err) {
    console.error("[getGraph] error:", err.message);
    res.status(500).json({ error: "Failed to load graph" });
  } finally {
    await session.close();
  }
}

/* GET /api/nodes/:id  → { node, children, parents, connected } */
export async function getNodeById(req, res) {
  const { id } = req.params;
  const session = getSession();
  try {
    const result = await session.run(
      `
      MATCH (n:GraphNode { id: $id })
      WHERE ${liveNode("n")}
      OPTIONAL MATCH (n)-[rc:HAS_HEAD|HAS_BRANCH]->(child:GraphNode)
        WHERE coalesce(rc.isDeleted, false) = false AND ${liveNode("child")}
      WITH n, child, rc ORDER BY rc.order ASC
      WITH n, collect(DISTINCT child) AS children
      OPTIONAL MATCH (parent:GraphNode)-[rp:HAS_HEAD|HAS_BRANCH]->(n)
        WHERE coalesce(rp.isDeleted, false) = false AND ${liveNode("parent")}
      WITH n, children, collect(DISTINCT parent) AS parents
      OPTIONAL MATCH (n)-[rx:RELATED_TO|DEPENDS_ON|INFLUENCES|CONTRIBUTES_TO]-(other:GraphNode)
        WHERE coalesce(rx.isDeleted, false) = false AND ${liveNode("other")}
      WITH n, children, parents, collect(DISTINCT other) AS connected
      RETURN n AS node, children, parents, connected
      `,
      { id }
    );

    if (result.records.length === 0) {
      return res.status(404).json({ error: "Node not found" });
    }

    const record = result.records[0];
    const node = shapeNode(record.get("node").properties);
    const children = record.get("children").map((c) => shapeNode(c.properties));
    const parents = record.get("parents").map((p) => shapeNode(p.properties));
    const connected = record.get("connected").map((c) => shapeNode(c.properties));

    res.json({ node, children, parents, connected });
  } catch (err) {
    console.error("[getNodeById] error:", err.message);
    res.status(500).json({ error: "Failed to fetch node" });
  } finally {
    await session.close();
  }
}

/* GET /api/nodes/:id/children → direct children ordered by relationship order */
export async function getNodeChildren(req, res) {
  const { id } = req.params;
  const session = getSession();
  try {
    const result = await session.run(
      `
      MATCH (:GraphNode { id: $id })-[r:HAS_HEAD|HAS_BRANCH]->(c:GraphNode)
      WHERE coalesce(r.isDeleted, false) = false AND ${liveNode("c")}
      RETURN c AS child, r.order AS order
      ORDER BY r.order ASC
      `,
      { id }
    );

    const children = result.records.map((rec) => ({
      ...shapeNode(rec.get("child").properties),
      order: toNumber(rec.get("order")),
    }));

    res.json({ children });
  } catch (err) {
    console.error("[getNodeChildren] error:", err.message);
    res.status(500).json({ error: "Failed to fetch children" });
  } finally {
    await session.close();
  }
}

/* =========================================================================
   WRITES  (admin / superadmin only — guarded by middleware on the routes)
   ========================================================================= */

/* POST /api/graph/nodes
   Create a node (strict: rejects missing title and duplicate id/slug). If
   parentId is supplied, also links parent→node so it appears in the tree. */
export async function createNode(req, res) {
  const {
    id, slug, title, subtitle, category, type, description, whyItMatters,
    content, examples, tags, sources, metadata, parentId, relType,
    // bilingual + translation bookkeeping (all optional / additive)
    titleFa, titleEn, subtitleFa, subtitleEn, descriptionFa, descriptionEn,
    contentFa, contentEn, whyItMattersFa, whyItMattersEn,
    tagsFa, tagsEn, sourcesFa, sourcesEn, examplesFa, examplesEn,
    translationStatus, translationUpdatedAt, translatedFrom, manuallyEditedLocales,
  } = req.body || {};

  if (!title || !String(title).trim()) {
    return res.status(400).json({ error: "Node title is required" });
  }

  const finalSlug = slugify(slug || title);
  const nodeId = (id && String(id).trim()) || finalSlug || `node-${uuid().slice(0, 8)}`;
  const linkType = relType || "HAS_BRANCH";

  if (parentId && !ALLOWED_REL_TYPES.includes(linkType)) {
    return res.status(400).json({
      error: `Invalid relationship type. Allowed: ${ALLOWED_REL_TYPES.join(", ")}`,
    });
  }

  const session = getSession();
  try {
    // Duplicate id/slug check (across all nodes, including soft-deleted, since
    // the uniqueness constraint covers them too).
    const dup = await session.run(
      `MATCH (n:GraphNode) WHERE n.id = $nodeId OR (n.slug = $finalSlug AND $finalSlug <> '') RETURN n LIMIT 1`,
      { nodeId, finalSlug }
    );
    if (dup.records.length) {
      return res.status(409).json({ error: "A node with this id or slug already exists" });
    }

    if (parentId) {
      const parent = await session.run(
        `MATCH (p:GraphNode { id: $parentId }) WHERE ${liveNode("p")} RETURN p`,
        { parentId }
      );
      if (parent.records.length === 0) {
        return res.status(404).json({ error: "Parent node not found" });
      }
    }

    const now = new Date().toISOString();
    const params = {
      id: nodeId,
      title: String(title).trim(),
      subtitle: subtitle || "",
      category: category || "",
      type: type || "child",
      description: description || "",
      whyItMatters: whyItMatters || "",
      content: content || "",
      examples: Array.isArray(examples) ? examples : [],
      tags: Array.isArray(tags) ? tags : [],
      sources: Array.isArray(sources) ? sources : [],
      // bilingual fields
      titleFa: titleFa || "",
      titleEn: titleEn || "",
      subtitleFa: subtitleFa || "",
      subtitleEn: subtitleEn || "",
      descriptionFa: descriptionFa || "",
      descriptionEn: descriptionEn || "",
      contentFa: contentFa || "",
      contentEn: contentEn || "",
      whyItMattersFa: whyItMattersFa || "",
      whyItMattersEn: whyItMattersEn || "",
      tagsFa: Array.isArray(tagsFa) ? tagsFa : [],
      tagsEn: Array.isArray(tagsEn) ? tagsEn : [],
      sourcesFa: Array.isArray(sourcesFa) ? sourcesFa : [],
      sourcesEn: Array.isArray(sourcesEn) ? sourcesEn : [],
      examplesFa: Array.isArray(examplesFa) ? examplesFa : [],
      examplesEn: Array.isArray(examplesEn) ? examplesEn : [],
      translationStatus: translationStatus || "",
      translationUpdatedAt: translationUpdatedAt || null,
      translatedFrom: translatedFrom || null,
      manuallyEditedLocales: Array.isArray(manuallyEditedLocales) ? manuallyEditedLocales : [],
      slug: finalSlug,
      metadata: metadata ? JSON.stringify(metadata) : null,
      now,
      actor: req.user?.id || "unknown",
    };

    const result = await session.run(
      `
      CREATE (n:GraphNode {
        id: $id, title: $title, subtitle: $subtitle, category: $category, type: $type,
        description: $description, whyItMatters: $whyItMatters, content: $content,
        examples: $examples, tags: $tags, sources: $sources,
        titleFa: $titleFa, titleEn: $titleEn, subtitleFa: $subtitleFa, subtitleEn: $subtitleEn,
        descriptionFa: $descriptionFa, descriptionEn: $descriptionEn,
        contentFa: $contentFa, contentEn: $contentEn,
        whyItMattersFa: $whyItMattersFa, whyItMattersEn: $whyItMattersEn,
        tagsFa: $tagsFa, tagsEn: $tagsEn, sourcesFa: $sourcesFa, sourcesEn: $sourcesEn,
        examplesFa: $examplesFa, examplesEn: $examplesEn,
        translationStatus: $translationStatus, translationUpdatedAt: $translationUpdatedAt,
        translatedFrom: $translatedFrom, manuallyEditedLocales: $manuallyEditedLocales,
        slug: $slug, metadata: $metadata,
        createdAt: $now, updatedAt: $now, createdBy: $actor, updatedBy: $actor, isDeleted: false
      })
      RETURN n AS node
      `,
      params
    );

    // Optional: attach to a parent so the node is visible in the radial tree.
    let relationship = null;
    if (parentId) {
      const orderRes = await session.run(
        `MATCH (p:GraphNode { id: $parentId })-[r]->(:GraphNode)
         WHERE coalesce(r.isDeleted,false)=false RETURN count(r) AS c`,
        { parentId }
      );
      const order = toNumber(orderRes.records[0].get("c")) || 0;
      const relId = uuid();
      const relRes = await session.run(
        `
        MATCH (p:GraphNode { id: $parentId })
        MATCH (c:GraphNode { id: $childId })
        MERGE (p)-[r:${linkType}]->(c)
        ON CREATE SET r.id = $relId
        SET r.order = $order, r.label = coalesce(r.label, ''), r.direction = coalesce(r.direction, 'out'),
            r.weight = coalesce(r.weight, 1), r.createdAt = $now, r.updatedAt = $now,
            r.createdBy = $actor, r.updatedBy = $actor, r.isDeleted = false
        RETURN r AS rel, type(r) AS relType
        `,
        { parentId, childId: nodeId, relId, order, now, actor: req.user?.id || "unknown" }
      );
      relationship = shapeRel(relRes.records[0].get("rel").properties, parentId, nodeId, relRes.records[0].get("relType"));
    }

    const node = shapeNode(result.records[0].get("node").properties);
    await writeAudit(session, {
      actor: actorOf(req), action: "NODE_CREATED", entityType: "node",
      entityId: node.id, before: null, after: node,
    });
    if (relationship) {
      await writeAudit(session, {
        actor: actorOf(req), action: "RELATIONSHIP_CREATED", entityType: "relationship",
        entityId: relationship.id, before: null, after: relationship,
      });
    }

    res.status(201).json({ node, relationship });
  } catch (err) {
    console.error("[createNode] error:", err.message);
    res.status(500).json({ error: "Failed to create node" });
  } finally {
    await session.close();
  }
}

/* PATCH /api/graph/nodes/:id  → update editable fields / popover content */
const EDITABLE_NODE_FIELDS = [
  "title", "subtitle", "category", "type", "description",
  "whyItMatters", "content", "examples", "tags", "sources",
  // bilingual variants
  "titleFa", "titleEn", "subtitleFa", "subtitleEn",
  "descriptionFa", "descriptionEn", "contentFa", "contentEn",
  "whyItMattersFa", "whyItMattersEn",
  "tagsFa", "tagsEn", "sourcesFa", "sourcesEn", "examplesFa", "examplesEn",
  // translation bookkeeping
  "translationStatus", "translationUpdatedAt", "translatedFrom", "manuallyEditedLocales",
];
/* Fields stored as arrays of primitives in Neo4j (coerced to [] if not an array). */
const ARRAY_NODE_FIELDS = [
  "examples", "tags", "sources",
  "tagsFa", "tagsEn", "sourcesFa", "sourcesEn", "examplesFa", "examplesEn",
  "manuallyEditedLocales",
];

export async function updateNode(req, res) {
  const { id } = req.params;
  const body = req.body || {};

  if ("title" in body && !String(body.title || "").trim()) {
    return res.status(400).json({ error: "Node title cannot be empty" });
  }

  const session = getSession();
  try {
    const existing = await session.run(
      `MATCH (n:GraphNode { id: $id }) WHERE ${liveNode("n")} RETURN n`,
      { id }
    );
    if (existing.records.length === 0) {
      return res.status(404).json({ error: "Node not found" });
    }
    const before = shapeNode(existing.records[0].get("n").properties);

    // Only apply whitelisted fields that were actually provided.
    const updates = {};
    for (const field of EDITABLE_NODE_FIELDS) {
      if (field in body) {
        if (ARRAY_NODE_FIELDS.includes(field)) {
          updates[field] = Array.isArray(body[field]) ? body[field] : [];
        } else if (field === "translationUpdatedAt" || field === "translatedFrom") {
          // nullable scalars — preserve null instead of coercing to ""
          updates[field] = body[field] == null ? null : body[field];
        } else {
          updates[field] = body[field] == null ? "" : body[field];
        }
      }
    }
    if ("metadata" in body) {
      updates.metadata = body.metadata ? JSON.stringify(body.metadata) : null;
    }

    const now = new Date().toISOString();
    const result = await session.run(
      `
      MATCH (n:GraphNode { id: $id })
      SET n += $updates, n.updatedAt = $now, n.updatedBy = $actor
      RETURN n AS node
      `,
      { id, updates, now, actor: req.user?.id || "unknown" }
    );

    const node = shapeNode(result.records[0].get("node").properties);
    await writeAudit(session, {
      actor: actorOf(req), action: "NODE_UPDATED", entityType: "node",
      entityId: id, before, after: node,
    });

    res.json({ node });
  } catch (err) {
    console.error("[updateNode] error:", err.message);
    res.status(500).json({ error: "Failed to update node" });
  } finally {
    await session.close();
  }
}

/* DELETE /api/graph/nodes/:id  → soft delete.
   If the node still has live relationships, require ?confirm=true; then its
   relationships are soft-deleted alongside it so the graph stays consistent. */
export async function deleteNode(req, res) {
  const { id } = req.params;
  const confirm = req.query.confirm === "true";
  const session = getSession();
  try {
    const existing = await session.run(
      `MATCH (n:GraphNode { id: $id }) WHERE ${liveNode("n")} RETURN n`,
      { id }
    );
    if (existing.records.length === 0) {
      return res.status(404).json({ error: "Node not found" });
    }
    const before = shapeNode(existing.records[0].get("n").properties);

    const relCountRes = await session.run(
      `MATCH (n:GraphNode { id: $id })-[r]-(:GraphNode)
       WHERE coalesce(r.isDeleted,false)=false RETURN count(r) AS c`,
      { id }
    );
    const relCount = toNumber(relCountRes.records[0].get("c")) || 0;
    if (relCount > 0 && !confirm) {
      return res.status(409).json({
        error: "Node has relationships. Re-send with confirm=true to delete it and its links.",
        relationshipCount: relCount,
      });
    }

    const now = new Date().toISOString();
    const actor = req.user?.id || "unknown";
    await session.run(
      `
      MATCH (n:GraphNode { id: $id })
      SET n.isDeleted = true, n.deletedAt = $now, n.deletedBy = $actor
      WITH n
      OPTIONAL MATCH (n)-[r]-(:GraphNode) WHERE coalesce(r.isDeleted,false)=false
      SET r.isDeleted = true, r.deletedAt = $now, r.deletedBy = $actor
      `,
      { id, now, actor }
    );

    await writeAudit(session, {
      actor: actorOf(req), action: "NODE_DELETED", entityType: "node",
      entityId: id, before, after: { ...before, isDeleted: true },
    });

    res.json({ ok: true, id, relationshipsDeleted: relCount });
  } catch (err) {
    console.error("[deleteNode] error:", err.message);
    res.status(500).json({ error: "Failed to delete node" });
  } finally {
    await session.close();
  }
}

/* POST /api/graph/relationships  → create a relationship between two nodes. */
export async function createRelationship(req, res) {
  const {
    sourceId, targetId, type, label, direction, weight, order,
    labelFa, labelEn, descriptionFa, descriptionEn,
  } = req.body || {};

  if (!sourceId || !targetId || !type) {
    return res.status(400).json({ error: "sourceId, targetId and type are required" });
  }
  if (sourceId === targetId) {
    return res.status(400).json({ error: "A relationship needs two distinct nodes" });
  }
  if (!ALLOWED_REL_TYPES.includes(type)) {
    return res.status(400).json({
      error: `Invalid relationship type. Allowed: ${ALLOWED_REL_TYPES.join(", ")}`,
    });
  }

  const session = getSession();
  try {
    const endpoints = await session.run(
      `MATCH (s:GraphNode { id: $sourceId }), (t:GraphNode { id: $targetId })
       WHERE ${liveNode("s")} AND ${liveNode("t")} RETURN s, t`,
      { sourceId, targetId }
    );
    if (endpoints.records.length === 0) {
      return res.status(404).json({ error: "Source or target node not found" });
    }

    const now = new Date().toISOString();
    const actor = req.user?.id || "unknown";
    // `type` is safe here: validated against ALLOWED_REL_TYPES above.
    const result = await session.run(
      `
      MATCH (s:GraphNode { id: $sourceId })
      MATCH (t:GraphNode { id: $targetId })
      MERGE (s)-[r:${type}]->(t)
      ON CREATE SET r.id = $relId, r.createdAt = $now, r.createdBy = $actor
      SET r.label = $label, r.labelFa = $labelFa, r.labelEn = $labelEn,
          r.descriptionFa = $descriptionFa, r.descriptionEn = $descriptionEn,
          r.direction = $direction, r.weight = $weight, r.order = $order,
          r.updatedAt = $now, r.updatedBy = $actor, r.isDeleted = false
      RETURN s.id AS source, t.id AS target, type(r) AS relType, r AS rel
      `,
      {
        sourceId, targetId,
        relId: uuid(),
        label: label || "",
        labelFa: labelFa || "",
        labelEn: labelEn || "",
        descriptionFa: descriptionFa || "",
        descriptionEn: descriptionEn || "",
        direction: direction || "out",
        weight: Number.isFinite(weight) ? weight : 1,
        order: Number.isFinite(order) ? order : 0,
        now, actor,
      }
    );

    const rec = result.records[0];
    const relationship = shapeRel(rec.get("rel").properties, rec.get("source"), rec.get("target"), rec.get("relType"));
    await writeAudit(session, {
      actor: actorOf(req), action: "RELATIONSHIP_CREATED", entityType: "relationship",
      entityId: relationship.id, before: null, after: relationship,
    });

    res.status(201).json({ relationship });
  } catch (err) {
    console.error("[createRelationship] error:", err.message);
    res.status(500).json({ error: "Failed to create relationship" });
  } finally {
    await session.close();
  }
}

/* PATCH /api/graph/relationships/:id → edit label/direction/weight/order. */
export async function updateRelationship(req, res) {
  const { id } = req.params;
  const body = req.body || {};
  const session = getSession();
  try {
    const existing = await session.run(
      `MATCH (s:GraphNode)-[r]->(t:GraphNode)
       WHERE r.id = $id AND coalesce(r.isDeleted,false)=false
       RETURN s.id AS source, t.id AS target, type(r) AS relType, r AS rel`,
      { id }
    );
    if (existing.records.length === 0) {
      return res.status(404).json({ error: "Relationship not found" });
    }
    const er = existing.records[0];
    const before = shapeRel(er.get("rel").properties, er.get("source"), er.get("target"), er.get("relType"));

    const updates = {};
    if ("label" in body) updates.label = body.label || "";
    if ("labelFa" in body) updates.labelFa = body.labelFa || "";
    if ("labelEn" in body) updates.labelEn = body.labelEn || "";
    if ("descriptionFa" in body) updates.descriptionFa = body.descriptionFa || "";
    if ("descriptionEn" in body) updates.descriptionEn = body.descriptionEn || "";
    if ("direction" in body) updates.direction = body.direction || "out";
    if ("weight" in body) updates.weight = Number.isFinite(body.weight) ? body.weight : 1;
    if ("order" in body) updates.order = Number.isFinite(body.order) ? body.order : 0;

    const now = new Date().toISOString();
    const result = await session.run(
      `
      MATCH (s:GraphNode)-[r]->(t:GraphNode)
      WHERE r.id = $id AND coalesce(r.isDeleted,false)=false
      SET r += $updates, r.updatedAt = $now, r.updatedBy = $actor
      RETURN s.id AS source, t.id AS target, type(r) AS relType, r AS rel
      `,
      { id, updates, now, actor: req.user?.id || "unknown" }
    );

    const rec = result.records[0];
    const relationship = shapeRel(rec.get("rel").properties, rec.get("source"), rec.get("target"), rec.get("relType"));
    await writeAudit(session, {
      actor: actorOf(req), action: "RELATIONSHIP_UPDATED", entityType: "relationship",
      entityId: id, before, after: relationship,
    });

    res.json({ relationship });
  } catch (err) {
    console.error("[updateRelationship] error:", err.message);
    res.status(500).json({ error: "Failed to update relationship" });
  } finally {
    await session.close();
  }
}

/* DELETE /api/graph/relationships/:id → soft delete. */
export async function deleteRelationship(req, res) {
  const { id } = req.params;
  const session = getSession();
  try {
    const existing = await session.run(
      `MATCH (s:GraphNode)-[r]->(t:GraphNode)
       WHERE r.id = $id AND coalesce(r.isDeleted,false)=false
       RETURN s.id AS source, t.id AS target, type(r) AS relType, r AS rel`,
      { id }
    );
    if (existing.records.length === 0) {
      return res.status(404).json({ error: "Relationship not found" });
    }
    const er = existing.records[0];
    const before = shapeRel(er.get("rel").properties, er.get("source"), er.get("target"), er.get("relType"));

    const now = new Date().toISOString();
    await session.run(
      `MATCH ()-[r]->() WHERE r.id = $id
       SET r.isDeleted = true, r.deletedAt = $now, r.deletedBy = $actor`,
      { id, now, actor: req.user?.id || "unknown" }
    );

    await writeAudit(session, {
      actor: actorOf(req), action: "RELATIONSHIP_DELETED", entityType: "relationship",
      entityId: id, before, after: { ...before, isDeleted: true },
    });

    res.json({ ok: true, id });
  } catch (err) {
    console.error("[deleteRelationship] error:", err.message);
    res.status(500).json({ error: "Failed to delete relationship" });
  } finally {
    await session.close();
  }
}
