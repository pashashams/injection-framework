/* Shared HTTP client for the admin auth + write APIs.

   - Always sends credentials so the httpOnly auth cookie rides along.
   - For state-changing methods, echoes the readable CSRF cookie back in the
     x-csrf-token header (double-submit pattern the backend verifies).
   - Throws an Error with the server's message (and attaches .status) so callers
     can branch on 401/403/409. */
export const API_URL = import.meta.env.VITE_API_URL || "http://localhost:4000";

const CSRF_COOKIE = "ifg_csrf";
const CSRF_HEADER = "x-csrf-token";

function readCookie(name) {
  const match = document.cookie.match(new RegExp("(?:^|; )" + name + "=([^;]*)"));
  return match ? decodeURIComponent(match[1]) : null;
}

export async function apiFetch(path, { method = "GET", body, headers = {} } = {}) {
  const opts = {
    method,
    credentials: "include",
    headers: { ...headers },
  };

  if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }

  // Attach CSRF token for anything that mutates state.
  if (method !== "GET" && method !== "HEAD") {
    const csrf = readCookie(CSRF_COOKIE);
    if (csrf) opts.headers[CSRF_HEADER] = csrf;
  }

  const res = await fetch(`${API_URL}${path}`, opts);

  let data = null;
  const text = await res.text();
  if (text) {
    try { data = JSON.parse(text); } catch { data = { raw: text }; }
  }

  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}
