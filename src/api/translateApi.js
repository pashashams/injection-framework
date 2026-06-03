/* Admin translation client. Calls the server-side, provider-agnostic endpoint
   (the provider API key lives ONLY on the server). Requires an authenticated
   admin/superadmin session; the shared client attaches the cookie + CSRF header.

   On failure this throws an Error with `.status` and `.code` so the editor can
   distinguish "not configured" (503 / NOT_CONFIGURED) from a transient provider
   error and show a non-blocking warning — saving Persian is never prevented. */
import { apiFetch } from "./client.js";

/* fieldName: e.g. "title" | "description" | "content" (the logical field)
   context:   optional { id, entityType, title, type, category } for accuracy */
export function translateField({ sourceLocale, targetLocale, fieldName, text, context, entityId }) {
  return apiFetch("/api/admin/translate", {
    method: "POST",
    body: { sourceLocale, targetLocale, fieldName, text, context, entityId },
  });
}
