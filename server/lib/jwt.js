/* JWT helpers for the admin auth system.
   The signed token carries the minimal user claims needed for authorization
   (id, email, role). It is delivered to the browser in an httpOnly cookie
   (see auth.controller.js) so client JS can never read or tamper with it. */
import jwt from "jsonwebtoken";

const SECRET = process.env.JWT_SECRET || "dev-only-secret-change-in-production";
const EXPIRES_IN = process.env.JWT_EXPIRES_IN || "7d";

/* Name of the httpOnly cookie holding the JWT. */
export const AUTH_COOKIE = "ifg_token";
/* Name of the readable cookie / header used for double-submit CSRF defense. */
export const CSRF_COOKIE = "ifg_csrf";
export const CSRF_HEADER = "x-csrf-token";

export function signToken(user) {
  return jwt.sign(
    { sub: user.id, email: user.email, role: user.role, name: user.name },
    SECRET,
    { expiresIn: EXPIRES_IN }
  );
}

export function verifyToken(token) {
  return jwt.verify(token, SECRET); // throws if invalid/expired
}
