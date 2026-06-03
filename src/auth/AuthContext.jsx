/* Auth context: holds the current user/role, exposes login/logout, and checks
   the existing session on mount via /api/auth/me.

   Role is the single source of truth the UI uses to decide whether to SHOW edit
   controls — but it is only cosmetic. Every write is independently authorized on
   the server, so a tampered client still can't write without a valid session. */
import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from "react";
import { login as apiLogin, logout as apiLogout, fetchMe } from "../api/authApi.js";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  // Check for an existing session once on mount.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const { user } = await fetchMe();
        if (alive) setUser(user);
      } catch {
        if (alive) setUser(null); // not logged in — that's the normal viewer case
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  const login = useCallback(async (email, password) => {
    const { user } = await apiLogin(email, password);
    setUser(user);
    return user;
  }, []);

  const logout = useCallback(async () => {
    try { await apiLogout(); } catch { /* ignore network errors on logout */ }
    setUser(null);
  }, []);

  const value = useMemo(() => {
    const role = user?.role || "viewer";
    return {
      user,
      role,
      loading,
      isAuthenticated: !!user,
      canEdit: role === "admin" || role === "superadmin",
      isSuperAdmin: role === "superadmin",
      login,
      logout,
    };
  }, [user, loading, login, logout]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within an AuthProvider");
  return ctx;
}
