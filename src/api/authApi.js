/* Auth API: login / me / logout. All go through the shared client so the
   session cookie and CSRF header are handled consistently. */
import { apiFetch } from "./client.js";

export function login(email, password) {
  return apiFetch("/api/auth/login", { method: "POST", body: { email, password } });
}

export function fetchMe() {
  return apiFetch("/api/auth/me");
}

export function logout() {
  return apiFetch("/api/auth/logout", { method: "POST", body: {} });
}
