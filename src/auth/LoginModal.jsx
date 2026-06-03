/* Sign-in modal. Minimal, theme-aware, RTL-friendly. Uses the existing .ifg-btn
   visual language; admin-specific styles live in the injected admin CSS. */
import React, { useState, useRef, useEffect } from "react";
import { X, LogIn } from "lucide-react";
import { useAuth } from "./AuthContext.jsx";

export default function LoginModal({ ui, onClose }) {
  const { login } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const emailRef = useRef(null);

  useEffect(() => {
    emailRef.current?.focus();
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await login(email.trim(), password);
      onClose();
    } catch (err) {
      setError(err.status === 401 ? ui.loginInvalid : (err.message || ui.loginFailed));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ifg-modal-overlay" onClick={onClose}>
      <div className="ifg-modal" role="dialog" aria-modal="true" aria-label={ui.signIn} onClick={(e) => e.stopPropagation()}>
        <div className="ifg-modal-head">
          <h2 className="ifg-modal-title">{ui.signIn}</h2>
          <button className="ifg-close" onClick={onClose} aria-label={ui.closeLabel}>
            <X size={16} strokeWidth={1.7} />
          </button>
        </div>

        <form className="ifg-form" onSubmit={submit}>
          <label className="ifg-field">
            <span className="ifg-field-label">{ui.email}</span>
            <input
              ref={emailRef}
              className="ifg-input"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              dir="ltr"
              autoComplete="username"
              required
            />
          </label>

          <label className="ifg-field">
            <span className="ifg-field-label">{ui.password}</span>
            <input
              className="ifg-input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              dir="ltr"
              autoComplete="current-password"
              required
            />
          </label>

          {error && <div className="ifg-form-error" role="alert">{error}</div>}

          <button className="ifg-btn ifg-btn-primary ifg-form-submit" type="submit" disabled={busy}>
            <LogIn size={14} strokeWidth={1.7} />
            <span>{busy ? ui.signingIn : ui.signIn}</span>
          </button>
        </form>
      </div>
    </div>
  );
}
