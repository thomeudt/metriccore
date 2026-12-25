import React, { useEffect, useRef, useState } from "react";

const NAV = [
  { view: "home", label: "Heute", icon: <circle cx="11" cy="11" r="8" /> },
  { view: "plan", label: "Plan", icon: <path d="M2 5h9M7 11h9M12 17h8" /> },
  { view: "form", label: "Erfassen", icon: <path d="M11 2v18M2 11h18" /> },
  { view: "progress", label: "Verlauf", icon: <path d="M2 4h18M2 11h18M2 18h18" /> },
];

export default function AppHeader({ view, user, onNavigate, onLogout }) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef(null);
  const name = user.name || user.email || "";

  useEffect(() => {
    if (!open) return;
    const close = (e) => {
      if (e.type === "keydown" ? e.key === "Escape" : !menuRef.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  const active = view === "checkin" ? "home" : view;

  return (
    <header className="app-header">
      <strong className="brand">MetricCore</strong>
      <nav className="app-nav" aria-label="Hauptnavigation">
        {NAV.map((item) => (
          <button key={item.view} type="button" aria-current={active === item.view ? "page" : undefined} onClick={() => onNavigate(item.view)}>
            <svg viewBox="0 0 22 22" aria-hidden="true">{item.icon}</svg>
            {item.label}
          </button>
        ))}
      </nav>
      <div className="account" ref={menuRef}>
        <button type="button" className="avatar" aria-label="Konto und Daten" aria-expanded={open} onClick={() => setOpen(!open)}>
          {name.trim().charAt(0).toUpperCase() || "?"}
        </button>
        {open ? (
          <div className="account-menu">
            <p className="quiet">{name}</p>
            <button type="button" onClick={() => { setOpen(false); onNavigate("settings"); }}>Integrations</button>
            <button type="button" onClick={() => { setOpen(false); onNavigate("admin"); }}>Daten und Import</button>
            <button type="button" onClick={onLogout}>Abmelden</button>
          </div>
        ) : null}
      </div>
    </header>
  );
}
