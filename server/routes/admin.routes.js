/* Admin-only utility routes (auth + CSRF + admin/superadmin role).

   Mounted at /api/admin. Currently exposes the translation endpoint used by the
   bilingual editor. adminGuard = [requireAuth, requireCsrf, requireRole(...)] so
   Viewers / unauthenticated requests are rejected server-side with 401/403,
   independent of any frontend gating. */
import { Router } from "express";
import { translate } from "../controllers/translate.controller.js";
import { adminGuard } from "../middleware/auth.middleware.js";

const router = Router();

router.post("/translate", adminGuard, translate);

export default router;
