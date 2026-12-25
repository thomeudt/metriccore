import React, { Suspense, lazy, useEffect, useRef } from "react";
import { createPortal } from "react-dom";

const MovementView = lazy(() => import("./MovementView.jsx"));
const ActiveSetView = lazy(() => import("./ActiveSetView.jsx"));

export default function MovementDialog({ mode = "preview", id, name, tempo, prescription, startImmediately, alreadyRecorded, canComplete, onComplete, onClose, returnFocusRef }) {
  const dialogRef = useRef(null);
  useEffect(() => {
    const app = document.querySelector(".App");
    const wasInert = app?.hasAttribute("inert");
    app?.setAttribute("inert", "");
    const previousFocus = returnFocusRef.current ?? document.activeElement;
    dialogRef.current?.querySelector("button")?.focus();
    const keydown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "Tab") {
        const elements = [...dialogRef.current.querySelectorAll("*")].filter((element) =>
          element.matches("button:not(:disabled), input:not(:disabled), [href], [tabindex]:not([tabindex='-1'])"));
        const first = elements[0], last = elements.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("keydown", keydown);
      if (!wasInert) app?.removeAttribute("inert");
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [onClose, returnFocusRef]);

  return createPortal(
    <div className="movement-overlay">
      <section ref={dialogRef} className="movement-view" role="dialog" aria-modal="true" aria-labelledby="movement-title" aria-describedby="movement-description">
        <Suspense fallback={<>
          <header className="movement-header">
            <h2 id="movement-title">{name}</h2>
            <button type="button" className="secondary" onClick={onClose}>Zurück zum Satz</button>
          </header>
          <p id="movement-description" role="status">Bewegung wird geladen …</p>
        </>}>
          {mode === "active"
            ? <ActiveSetView id={id} name={name} tempo={tempo} prescription={prescription} startImmediately={startImmediately} alreadyRecorded={alreadyRecorded}
              onClose={onClose} onComplete={onComplete} canComplete={canComplete} />
            : <MovementView id={id} tempo={tempo} onClose={onClose} />}
        </Suspense>
      </section>
    </div>,
    document.body,
  );
}
