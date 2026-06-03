/* One-time, IDEMPOTENT bilingual migration for the :GraphNode radial graph.

   Goal: move the Persian content that historically lived ONLY in the frontend
   overlay (src/graph-fa-data.js → DATA_FA / CATEGORY_FA) into Neo4j as proper
   `*Fa` fields, and backfill the matching `*En` fields from the existing legacy
   single-language fields (which are English for every :GraphNode — verified
   against src/graph-seed-data.js DATA). After this runs and is verified, Neo4j
   becomes the single source of truth and the runtime overlay can be retired.

   SAFETY (matches the approved correction list):
     - FILL-WHEN-EMPTY ONLY. Every field is written via a CASE that keeps any
       existing value, so admin-edited bilingual content is NEVER overwritten and
       re-running is a no-op.
     - Never touches isDeleted / deletedAt / deletedBy.
     - Only matches LIVE nodes (coalesce(isDeleted,false)=false) → soft-deleted
       nodes are never resurrected or modified.
     - Never deletes anything. Admin-created nodes that have no DATA_FA entry are
       kept; they simply get titleEn from their legacy field and an empty titleFa
       for an admin to fill/translate later.

   USAGE:
     node migrate-bilingual.js --dry-run   # report coverage, write nothing
     node migrate-bilingual.js             # apply the migration (safe to re-run)
     node migrate-bilingual.js --verify    # read back a sample from Neo4j

   (npm scripts are added in package.json: migrate:bilingual / :dry / :verify) */

import dotenv from "dotenv";
import { getSession, closeDriver } from "./neo4j.js";
import { DATA_FA } from "../src/graph-fa-data.js";

dotenv.config();

const DRY_RUN = process.argv.includes("--dry-run");
const VERIFY = process.argv.includes("--verify");

const faEntry = (id) => DATA_FA[id] || {};

/* Idempotent per-node fill. En fields come from the node's OWN legacy fields
   (English for every :GraphNode); Fa fields come from the DATA_FA overlay. Each
   assignment keeps an existing non-empty value untouched. */
const NODE_FILL_CYPHER = `
MATCH (n:GraphNode { id: $id })
WHERE coalesce(n.isDeleted, false) = false
SET
  n.titleEn          = CASE WHEN n.titleEn IS NULL OR n.titleEn = ''                 THEN coalesce(n.title, '')        ELSE n.titleEn END,
  n.subtitleEn       = CASE WHEN n.subtitleEn IS NULL OR n.subtitleEn = ''           THEN coalesce(n.subtitle, '')     ELSE n.subtitleEn END,
  n.descriptionEn    = CASE WHEN n.descriptionEn IS NULL OR n.descriptionEn = ''     THEN coalesce(n.description, '')  ELSE n.descriptionEn END,
  n.whyItMattersEn   = CASE WHEN n.whyItMattersEn IS NULL OR n.whyItMattersEn = ''   THEN coalesce(n.whyItMatters, '') ELSE n.whyItMattersEn END,
  n.contentEn        = CASE WHEN n.contentEn IS NULL OR n.contentEn = ''             THEN coalesce(n.content, '')      ELSE n.contentEn END,
  n.examplesEn       = CASE WHEN n.examplesEn IS NULL OR size(coalesce(n.examplesEn, [])) = 0 THEN coalesce(n.examples, []) ELSE n.examplesEn END,
  n.titleFa          = CASE WHEN n.titleFa IS NULL OR n.titleFa = ''                 THEN $faTitle       ELSE n.titleFa END,
  n.descriptionFa    = CASE WHEN n.descriptionFa IS NULL OR n.descriptionFa = ''     THEN $faDescription ELSE n.descriptionFa END,
  n.whyItMattersFa   = CASE WHEN n.whyItMattersFa IS NULL OR n.whyItMattersFa = ''   THEN $faWhy         ELSE n.whyItMattersFa END,
  n.examplesFa       = CASE WHEN n.examplesFa IS NULL OR size(coalesce(n.examplesFa, [])) = 0 THEN $faExamples ELSE n.examplesFa END,
  n.manuallyEditedLocales = coalesce(n.manuallyEditedLocales, []),
  n.translationStatus     = CASE WHEN n.translationStatus IS NULL OR n.translationStatus = '' THEN 'migrated' ELSE n.translationStatus END
RETURN
  n.titleFa AS titleFa, n.titleEn AS titleEn,
  n.descriptionFa AS descriptionFa, n.descriptionEn AS descriptionEn
`;

async function listLiveNodeIds(session) {
  const res = await session.run(
    `MATCH (n:GraphNode) WHERE coalesce(n.isDeleted,false)=false RETURN n.id AS id ORDER BY id`
  );
  return res.records.map((r) => r.get("id"));
}

async function dryRun(session) {
  const ids = await listLiveNodeIds(session);
  const covered = [];
  const uncovered = [];
  for (const id of ids) {
    if (DATA_FA[id] && (DATA_FA[id].title || DATA_FA[id].description)) covered.push(id);
    else uncovered.push(id);
  }
  console.log(`[migrate:dry] live :GraphNode count: ${ids.length}`);
  console.log(`[migrate:dry] have Persian (DATA_FA) coverage: ${covered.length}`);
  console.log(`[migrate:dry] NO Persian overlay (will get empty titleFa): ${uncovered.length}`);
  if (uncovered.length) {
    console.log(`[migrate:dry] uncovered ids (admin-created / not in DATA_FA):`);
    uncovered.forEach((id) => console.log(`    - ${id}`));
  }
  console.log(`[migrate:dry] no data was written.`);
}

async function verify(session) {
  const sampleIds = ["framework", "mindset", "ai-root", "ai-ali-farhadi", "ai-rade-ai"];
  const res = await session.run(
    `MATCH (n:GraphNode) WHERE n.id IN $ids
     RETURN n.id AS id, n.titleFa AS titleFa, n.titleEn AS titleEn,
            n.descriptionFa AS descriptionFa, n.descriptionEn AS descriptionEn,
            n.examplesFa AS examplesFa, n.translationStatus AS status`,
    { ids: sampleIds }
  );
  console.log(`[migrate:verify] sample of migrated bilingual fields from Neo4j:\n`);
  for (const rec of res.records) {
    console.log(`  ${rec.get("id")}  [${rec.get("status")}]`);
    console.log(`    titleFa: ${rec.get("titleFa")}`);
    console.log(`    titleEn: ${rec.get("titleEn")}`);
    console.log(`    descFa : ${(rec.get("descriptionFa") || "").slice(0, 60)}…`);
    console.log(`    descEn : ${(rec.get("descriptionEn") || "").slice(0, 60)}…`);
    console.log(`    exFa   : ${JSON.stringify(rec.get("examplesFa"))}`);
    console.log("");
  }
  // coverage counts
  const counts = await session.run(
    `MATCH (n:GraphNode) WHERE coalesce(n.isDeleted,false)=false
     RETURN
       count(n) AS total,
       sum(CASE WHEN n.titleEn IS NOT NULL AND n.titleEn <> '' THEN 1 ELSE 0 END) AS withTitleEn,
       sum(CASE WHEN n.titleFa IS NOT NULL AND n.titleFa <> '' THEN 1 ELSE 0 END) AS withTitleFa`
  );
  const c = counts.records[0];
  console.log(`[migrate:verify] live nodes: ${c.get("total")}, with titleEn: ${c.get("withTitleEn")}, with titleFa: ${c.get("withTitleFa")}`);
}

async function apply(session) {
  const ids = await listLiveNodeIds(session);
  let touched = 0, faFilled = 0, faMissing = 0;
  for (const id of ids) {
    const fa = faEntry(id);
    const res = await session.run(NODE_FILL_CYPHER, {
      id,
      faTitle: fa.title || "",
      faDescription: fa.description || "",
      faWhy: fa.whyItMatters || "",
      faExamples: Array.isArray(fa.examples) ? fa.examples : [],
    });
    if (res.records.length) {
      touched++;
      if (res.records[0].get("titleFa")) faFilled++;
      else faMissing++;
    }
  }

  // Relationships: seed labelEn from any pre-existing label (all seeded labels
  // are '' today, so this is mostly a no-op; included for completeness/safety).
  const relRes = await session.run(
    `MATCH (:GraphNode)-[r]->(:GraphNode)
     WHERE coalesce(r.isDeleted,false)=false
     SET r.labelEn = CASE WHEN (r.labelEn IS NULL OR r.labelEn = '') AND r.label IS NOT NULL AND r.label <> ''
                          THEN r.label ELSE coalesce(r.labelEn, '') END,
         r.labelFa = coalesce(r.labelFa, ''),
         r.descriptionFa = coalesce(r.descriptionFa, ''),
         r.descriptionEn = coalesce(r.descriptionEn, '')
     RETURN count(r) AS c`
  );

  console.log(`[migrate] live nodes processed: ${touched}`);
  console.log(`[migrate]   - filled/has titleFa (Persian): ${faFilled}`);
  console.log(`[migrate]   - no Persian overlay (titleFa empty): ${faMissing}`);
  console.log(`[migrate] relationships normalized: ${relRes.records[0].get("c")}`);
  console.log(`[migrate] done ✓  (re-running is safe — fill-when-empty only)`);
}

async function main() {
  const session = getSession();
  try {
    if (VERIFY) {
      await verify(session);
    } else if (DRY_RUN) {
      await dryRun(session);
    } else {
      await apply(session);
      console.log(`[migrate] tip: run \`node migrate-bilingual.js --verify\` to inspect the result.`);
    }
  } catch (err) {
    console.error(`[migrate] FAILED:`, err.message);
    process.exitCode = 1;
  } finally {
    await session.close();
    await closeDriver();
  }
}

main();
