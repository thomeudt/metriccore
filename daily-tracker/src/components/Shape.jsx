// Zeichensystem: Quadrat = Gym, Kreis = Rad. Kontur = geplant, gefuellt = erledigt.
import React from "react";

export function Shapes({ gym, ride, gymDone, rideDone, other = false, otherDone = false, size = 16 }) {
  const both = gym && ride;
  const none = !gym && !ride && !other;
  return (
    <svg
      className="shapes"
      width={both ? size * 2.25 : size}
      height={size}
      viewBox={both ? "0 0 36 16" : "0 0 16 16"}
      aria-hidden="true"
    >
      {gym ? <rect className={`shape-gym ${gymDone ? "is-done" : ""}`} x="1.5" y="1.5" width="13" height="13" strokeWidth="2" /> : null}
      {ride ? <circle className={`shape-ride ${rideDone ? "is-done" : ""}`} cx={both ? 28 : 8} cy="8" r="6.5" strokeWidth="2" /> : null}
      {other && !gym && !ride ? <rect className={`shape-other ${otherDone ? "is-done" : ""}`} x="1.5" y="1.5" width="13" height="13" strokeWidth="2" /> : null}
      {none ? <path className="shape-none" d="M3 8h10" strokeWidth="2" /> : null}
    </svg>
  );
}

export function HeroShapes({ gym, ride, gymDone, rideDone }) {
  if (!gym && !ride) return null;
  const both = gym && ride;
  return (
    <svg className="hero-shapes" viewBox="0 0 230 190" aria-hidden="true">
      {gym ? <rect className={`shape-gym ${gymDone ? "is-done" : ""}`} x={both ? 10 : 80} y="50" width="112" height="112" strokeWidth="10" /> : null}
      {ride ? <circle className={`shape-ride ${rideDone ? "is-done" : ""}`} cx="146" cy="78" r="66" strokeWidth="10" /> : null}
    </svg>
  );
}
