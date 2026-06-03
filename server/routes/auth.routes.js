import { Router } from "express";
import { login, me, logout } from "../controllers/auth.controller.js";
import { requireAuth } from "../middleware/auth.middleware.js";

const router = Router();

// Public: exchange credentials for a session cookie.
router.post("/login", login);

// Authenticated: who am I?
router.get("/me", requireAuth, me);

// Clear the session cookies.
router.post("/logout", logout);

export default router;
