/* Auth endpoints: login / me / logout.

   Login issues two cookies:
   - ifg_token (httpOnly)  : the signed JWT. Client JS can't read it.
   - ifg_csrf  (readable)  : a random token the SPA echoes back in the
                             x-csrf-token header for double-submit CSRF defense.

   Cookies use SameSite=Lax. The Vite dev origin (localhost:5173) and the API
   (localhost:4000) share the same site ("localhost"), so the cookie rides along
   on XHR while still being protected from true cross-site requests. */
import { v4 as uuid } from "uuid";
import { getSession } from "../neo4j.js";
import { findUserByEmail, findUserById, verifyPassword, publicUser } from "../lib/users.js";
import { signToken, AUTH_COOKIE, CSRF_COOKIE } from "../lib/jwt.js";

const COOKIE_SECURE = process.env.COOKIE_SECURE === "true";
const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;

function authCookieOptions() {
  return {
    httpOnly: true,
    secure: COOKIE_SECURE,
    sameSite: "lax",
    maxAge: SEVEN_DAYS,
    path: "/",
  };
}

function csrfCookieOptions() {
  return {
    httpOnly: false, // must be readable by the SPA to echo into the header
    secure: COOKIE_SECURE,
    sameSite: "lax",
    maxAge: SEVEN_DAYS,
    path: "/",
  };
}

/* POST /api/auth/login  { email, password } */
export async function login(req, res) {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: "Email and password are required" });
  }

  const session = getSession();
  try {
    const user = await findUserByEmail(session, email);
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      // Same message for "no user" and "bad password" — don't leak which.
      return res.status(401).json({ error: "Invalid credentials" });
    }

    const token = signToken(publicUser(user));
    const csrf = uuid();
    res.cookie(AUTH_COOKIE, token, authCookieOptions());
    res.cookie(CSRF_COOKIE, csrf, csrfCookieOptions());
    res.json({ user: publicUser(user), csrfToken: csrf });
  } catch (err) {
    console.error("[login] error:", err.message);
    res.status(500).json({ error: "Login failed" });
  } finally {
    await session.close();
  }
}

/* GET /api/auth/me  → current user from the cookie (or 401). */
export async function me(req, res) {
  // requireAuth has already validated the token and set req.user.
  const session = getSession();
  try {
    const user = await findUserById(session, req.user.id);
    if (!user) return res.status(401).json({ error: "Session no longer valid" });
    res.json({ user: publicUser(user) });
  } catch (err) {
    console.error("[me] error:", err.message);
    res.status(500).json({ error: "Failed to load session" });
  } finally {
    await session.close();
  }
}

/* POST /api/auth/logout → clear both cookies. */
export async function logout(req, res) {
  res.clearCookie(AUTH_COOKIE, { ...authCookieOptions(), maxAge: undefined });
  res.clearCookie(CSRF_COOKIE, { ...csrfCookieOptions(), maxAge: undefined });
  res.json({ ok: true });
}
