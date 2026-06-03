/* POST /api/admin/translate  — Admin/Super Admin only (guarded on the route).

   Generates a translation for a SINGLE field via the configured provider
   (see lib/translate.js). It does NOT persist anything itself — the translated
   text is returned to the editor, which lets the Admin review/edit it before the
   node is saved. That keeps "translation failure must not block saving" true:
   this endpoint failing only means the Admin types the English manually.

   Best-effort audit: on success we record a lightweight TRANSLATION_APPLIED entry
   (sourceLocale, targetLocale, fieldName, provider, timestamp) so translation
   activity is traceable. Audit failure never affects the response. */
import { getSession } from "../neo4j.js";
import { writeAudit } from "../lib/audit.js";
import {
  translateText,
  isTranslationConfigured,
  getTranslationProvider,
} from "../lib/translate.js";

export async function translate(req, res) {
  const { sourceLocale, targetLocale, fieldName, text, context, entityId } = req.body || {};

  if (!sourceLocale || !targetLocale) {
    return res.status(400).json({ error: "sourceLocale and targetLocale are required" });
  }
  if (!String(text || "").trim()) {
    return res.status(400).json({ error: "No text to translate" });
  }

  // Clear, non-fatal signal when nothing is configured — the editor turns this
  // into a warning and falls back to manual English editing.
  if (!isTranslationConfigured()) {
    return res.status(503).json({
      error: "Translation is not configured on the server. You can edit the English field manually.",
      code: "NOT_CONFIGURED",
      provider: getTranslationProvider(),
    });
  }

  try {
    const result = await translateText({ sourceLocale, targetLocale, fieldName, text, context });

    // Best-effort audit (never blocks the response).
    const session = getSession();
    try {
      await writeAudit(session, {
        actor: { id: req.user?.id || "unknown", role: req.user?.role || "unknown" },
        action: "TRANSLATION_APPLIED",
        entityType: context?.entityType || "node",
        entityId: entityId || context?.id || "",
        before: null,
        after: {
          sourceLocale,
          targetLocale,
          fieldName: fieldName || "",
          provider: result.provider,
          model: result.model || null,
          translatedAt: new Date().toISOString(),
        },
      });
    } finally {
      await session.close();
    }

    return res.json(result);
  } catch (err) {
    console.error("[translate] provider error:", err.message);
    // Local service down / loading / timed out → clear 503 (non-fatal).
    if (err.code === "SERVICE_UNAVAILABLE") {
      return res.status(503).json({
        error: "Local translation service is unavailable or timed out.",
        code: "SERVICE_UNAVAILABLE",
      });
    }
    return res.status(502).json({
      error: "Translation failed. You can edit the English field manually.",
      code: err.code || "PROVIDER_ERROR",
    });
  }
}
