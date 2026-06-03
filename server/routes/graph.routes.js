import { Router } from "express";
import {
  health,
  getGraph,
  getNodeById,
  getNodeChildren,
  createNode,
  updateNode,
  deleteNode,
  createRelationship,
  updateRelationship,
  deleteRelationship,
} from "../controllers/graph.controller.js";
import { adminGuard } from "../middleware/auth.middleware.js";

const router = Router();

/* ---- Public reads (soft-delete aware) ---- */
router.get("/health", health);
router.get("/graph", getGraph);
router.get("/nodes/:id", getNodeById);
router.get("/nodes/:id/children", getNodeChildren);

/* ---- Admin writes (require auth + CSRF + admin/superadmin role) ----
   adminGuard = [requireAuth, requireCsrf, requireRole("admin","superadmin")].
   An unauthenticated or viewer request is rejected with 401/403 here, on the
   server — independent of any frontend gating. */
router.post("/graph/nodes", adminGuard, createNode);
router.patch("/graph/nodes/:id", adminGuard, updateNode);
router.delete("/graph/nodes/:id", adminGuard, deleteNode);

router.post("/graph/relationships", adminGuard, createRelationship);
router.patch("/graph/relationships/:id", adminGuard, updateRelationship);
router.delete("/graph/relationships/:id", adminGuard, deleteRelationship);

export default router;
