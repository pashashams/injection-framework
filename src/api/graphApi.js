/* Public graph reads. These go through the shared client so the auth cookie
   rides along when present (harmless for logged-out viewers — reads are public).
   The response now also includes `links` (semantic cross-links) alongside the
   keyed-by-id `data` tree. */
import { apiFetch } from "./client.js";

export function getGraph() {
  return apiFetch("/api/graph");
}

export function getHealth() {
  return apiFetch("/api/health");
}

export function getNode(id) {
  return apiFetch(`/api/nodes/${encodeURIComponent(id)}`);
}

export function getNodeChildren(id) {
  return apiFetch(`/api/nodes/${encodeURIComponent(id)}/children`);
}
