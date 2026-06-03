/* Authentication + authorization + CSRF middleware for write endpoints.

   - requireAuth   : verifies the JWT from the httpOnly cookie, attaches req.user.
   - requireRole   : gate by role; responds 403 if the user lacks the role.
   - requireCsrf   : double-submit cookie check for state-changing requests.

   IMPORTANT: these run on the SERVER, independent of any frontend role checks.
   An unauthenticated or under-privileged write is rejected here with 401/403. */
import { verifyToken, AUTH_COOKIE, CSRF_COOKIE, CSRF_HEADER } from "../lib/jwt.js";

/* Populate req.user from the auth cookie, or 401. */
export function requireAuth(req, res, next) {
  const token = req.cookies?.[AUTH_COOKIE];
  if (!token) {
    return res.status(401).json({ error: "Authentication required" });
  }
  try {
    const payload = verifyToken(token);
    req.user = {
      id: payload.sub,
      email: payload.email,
      role: payload.role,
      name: payload.name,
    };
    next();
  } catch (err) {
    return res.status(401).json({ error: "Invalid or expired session" });
  }
}

/* Gate by one of the allowed roles. Must run AFTER requireAuth. */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: "Authentication required" });
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: "Insufficient permissions" });
    }
    next();
  };
}

/* Double-submit CSRF guard: the readable CSRF cookie must match the header the
   client echoes back. Because a cross-site attacker can send the cookie but not
   read it (and therefore cannot set the matching header), this blocks CSRF while
   the auth cookie stays httpOnly. Apply to state-changing routes. */
export function requireCsrf(req, res, next) {
  const cookieToken = req.cookies?.[CSRF_COOKIE];
  const headerToken = req.get(CSRF_HEADER);
  if (!cookieToken || !headerToken || cookieToken !== headerToken) {
    return res.status(403).json({ error: "Invalid CSRF token" });
  }
  next();
}

/* Convenience: the standard guard stack for graph write endpoints. */
export const adminGuard = [requireAuth, requireCsrf, requireRole("admin", "superadmin")];
export const superAdminGuard = [requireAuth, requireCsrf, requireRole("superadmin")];
