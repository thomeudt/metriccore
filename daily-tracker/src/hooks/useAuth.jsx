import { useState, useEffect, useCallback, useRef } from "react";
import { API_URL } from "../apiConfig";

export function useAuth() {
  const withApi = useCallback((path) => `${API_URL}${path}`, []);
  const withAuth = useCallback((path) => `${API_URL.replace(/\/api$/, "")}${path}`, []);
  const [googleToken, setGoogleToken] = useState(
    () => localStorage.getItem("repify_google_token") || null
  );
  const [googleUser, setGoogleUser] = useState(() => {
    try {
      const raw = localStorage.getItem("repify_google_user");
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed.exp && parsed.exp * 1000 < Date.now()) {
        localStorage.removeItem("repify_google_token");
        localStorage.removeItem("repify_google_user");
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  });
  const [csrfToken, setCsrfToken] = useState(null);
  const [oidcEnabled, setOidcEnabled] = useState(false);
  const [googleEnabled, setGoogleEnabled] = useState(true);
  const [authLoading, setAuthLoading] = useState(() => !(googleToken && googleUser));
  const [sessionExpiringSoon, setSessionExpiringSoon] = useState(false);
  const refreshTimerRef = useRef(null);
  const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;

  const authHeaders = useCallback(() => ({
    ...(googleToken ? { Authorization: `Bearer ${googleToken}` } : {}),
    ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
  }), [googleToken, csrfToken]);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch(withAuth("/auth/config"), { credentials: "include" }).then((res) => res.ok ? res.json() : null),
      fetch(withAuth("/auth/session"), { credentials: "include" }).then((res) => res.ok ? res.json() : null),
    ]).then(([config, session]) => {
      if (!active) return;
      setOidcEnabled(Boolean(config?.oidcEnabled));
      setGoogleEnabled(config?.googleEnabled !== false);
      if (session?.user) {
        setGoogleToken(null);
        localStorage.removeItem("repify_google_token");
        localStorage.removeItem("repify_google_user");
        setGoogleUser(session.user);
        setCsrfToken(session.csrfToken || null);
        setSessionExpiringSoon(false);
      }
    }).catch((error) => {
      console.warn("Could not check the browser session:", error);
    }).finally(() => {
      if (active) setAuthLoading(false);
    });
    return () => { active = false; };
  }, [withAuth]);

  const handleLogout = useCallback(async () => {
    if (csrfToken && googleUser?.authMethod === "oidc_browser") {
      try {
        await fetch(withAuth("/auth/logout"), {
          method: "POST",
          credentials: "include",
          headers: { "X-CSRF-Token": csrfToken },
        });
      } catch (error) {
        console.warn("Could not end the browser session:", error);
      }
    }
    try {
      if (window.google?.accounts?.id && googleUser?.email) {
        window.google.accounts.id.revoke(googleUser.email, () => {});
      }
    } catch (error) {
      console.warn("Google revoke failed:", error);
    }
    setGoogleToken(null);
    setGoogleUser(null);
    setCsrfToken(null);
    setSessionExpiringSoon(false);
    localStorage.removeItem("repify_google_token");
    localStorage.removeItem("repify_google_user");
  }, [csrfToken, googleUser, withAuth]);

  const handleGoogleLogin = useCallback((credential) => {
    (async () => {
      try {
        const res = await fetch(withApi("/me"), {
          credentials: "include",
          headers: { Authorization: `Bearer ${credential}` },
        });
        if (!res.ok) {
          alert(`Login not available (HTTP ${res.status}).`);
          return;
        }
        const body = await res.json();
        const user = body.user;
        setGoogleUser(user);
        setGoogleToken(credential);
        setCsrfToken(null);
        localStorage.setItem("repify_google_token", credential);
        localStorage.setItem("repify_google_user", JSON.stringify(user));
        setSessionExpiringSoon(false);
      } catch (error) {
        console.error("Login/backend check failed:", error);
        alert("Login failed. Is the backend reachable?");
      }
    })();
  }, [withApi]);

  const handleOidcLogin = useCallback(() => {
    window.location.assign(withAuth("/auth/oidc/login"));
  }, [withAuth]);

  const handleGoogleLink = useCallback(async (credential, discardMasterplanSha256) => {
    const response = await fetch(withApi("/auth/link/google"), {
      method: "POST",
      credentials: "include",
      headers: {
        Authorization: `Bearer ${credential}`,
        "Content-Type": "application/json",
        ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
      },
      body: JSON.stringify({
        ...(discardMasterplanSha256 ? { discardMasterplanSha256 } : {}),
      }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    setGoogleUser((current) => current ? { ...current, userId: result.userId } : current);
    return result;
  }, [csrfToken, withApi]);

  const triggerReauth = useCallback(() => {
    setSessionExpiringSoon(true);
    try {
      window.google?.accounts?.id?.prompt();
    } catch (error) {
      console.warn("Could not start Google reauthentication:", error);
    }
  }, []);

  useEffect(() => {
    if (!googleToken || googleUser?.authMethod === "oidc_browser") return;
    fetch(withApi("/me"), { headers: authHeaders(), credentials: "include" })
      .then((res) => {
        if (!res.ok) handleLogout();
      })
      .catch((error) => console.warn("Could not check /me:", error));
  }, [googleToken, googleUser, authHeaders, handleLogout, withApi]);

  useEffect(() => {
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    if (!googleToken || !googleUser?.exp) return undefined;
    const fireAt = googleUser.exp * 1000 - 5 * 60 * 1000;
    if (fireAt <= Date.now()) {
      refreshTimerRef.current = setTimeout(triggerReauth, 0);
      return () => clearTimeout(refreshTimerRef.current);
    }
    refreshTimerRef.current = setTimeout(triggerReauth, fireAt - Date.now());
    return () => clearTimeout(refreshTimerRef.current);
  }, [googleToken, googleUser?.exp, triggerReauth]);

  return {
    googleToken,
    googleUser,
    clientId,
    authHeaders,
    authLoading,
    oidcEnabled,
    googleEnabled,
    handleGoogleLogin,
    handleGoogleLink,
    handleOidcLogin,
    handleLogout,
    triggerReauth,
    sessionExpiringSoon,
  };
}
