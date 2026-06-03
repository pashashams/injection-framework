/* Admin write API — node + relationship CRUD. Every call requires an
   authenticated admin/superadmin session (enforced server-side); the shared
   client attaches the cookie + CSRF header automatically. */
import { apiFetch } from "./client.js";

/* ---- Nodes ---- */
export function createNode(node) {
  return apiFetch("/api/graph/nodes", { method: "POST", body: node });
}

export function updateNode(id, fields) {
  return apiFetch(`/api/graph/nodes/${encodeURIComponent(id)}`, { method: "PATCH", body: fields });
}

/* confirm=true is required when the node still has live relationships. */
export function deleteNode(id, { confirm = false } = {}) {
  const q = confirm ? "?confirm=true" : "";
  return apiFetch(`/api/graph/nodes/${encodeURIComponent(id)}${q}`, { method: "DELETE" });
}

/* ---- Relationships ---- */
export function createRelationship(rel) {
  return apiFetch("/api/graph/relationships", { method: "POST", body: rel });
}

export function updateRelationship(id, fields) {
  return apiFetch(`/api/graph/relationships/${encodeURIComponent(id)}`, { method: "PATCH", body: fields });
}

export function deleteRelationship(id) {
  return apiFetch(`/api/graph/relationships/${encodeURIComponent(id)}`, { method: "DELETE" });
}
