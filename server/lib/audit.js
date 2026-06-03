/* Audit log helper.

   Every Admin/Super Admin write goes through writeAudit(), which creates an
   :AuditLog node in Neo4j. `before`/`after` are JSON-stringified because Neo4j
   property values must be primitives or arrays of primitives — not nested maps.

   The call is intentionally best-effort: a failure to write the audit row must
   never roll back or fail the actual graph change, so it is caught and logged. */
import { v4 as uuid } from "uuid";

export const AUDIT_ACTIONS = [
  "NODE_CREATED",
  "NODE_UPDATED",
  "NODE_DELETED",
  "NODE_RESTORED",
  "RELATIONSHIP_CREATED",
  "RELATIONSHIP_UPDATED",
  "RELATIONSHIP_DELETED",
  "RELATIONSHIP_RESTORED",
  "USER_ROLE_CHANGED",
  "TRANSLATION_APPLIED",
];

/* actor: { id, role }; entityType: 'node' | 'relationship' | 'user' */
export async function writeAudit(session, { actor, action, entityType, entityId, before, after }) {
  try {
    await session.run(
      `
      CREATE (a:AuditLog {
        id: $id,
        actorId: $actorId,
        actorRole: $actorRole,
        action: $action,
        entityType: $entityType,
        entityId: $entityId,
        before: $before,
        after: $after,
        timestamp: $timestamp
      })
      `,
      {
        id: uuid(),
        actorId: actor?.id || "unknown",
        actorRole: actor?.role || "unknown",
        action,
        entityType,
        entityId: entityId == null ? "" : String(entityId),
        before: before == null ? null : JSON.stringify(before),
        after: after == null ? null : JSON.stringify(after),
        timestamp: new Date().toISOString(),
      }
    );
  } catch (err) {
    console.error("[audit] failed to write audit log:", err.message);
  }
}
