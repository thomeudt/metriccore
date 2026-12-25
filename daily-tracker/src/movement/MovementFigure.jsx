import React from "react";
import { exerciseGeometry } from "./geometry.js";

function Shape({ shape, ...props }) {
  if (shape.kind === "line") {
    return <line x1={shape.from[0]} y1={shape.from[1]} x2={shape.to[0]} y2={shape.to[1]} strokeWidth={shape.width} {...props} />;
  }
  if (shape.kind === "circle") {
    return <circle cx={shape.center[0]} cy={shape.center[1]} r={shape.radius} {...props} />;
  }
  return <rect x={shape.x} y={shape.y} width={shape.width} height={shape.height} {...props} />;
}

export default function MovementFigure({ exercise, position }) {
  const { equipment, body, bodyFar, ghost, detail, muscle, axis } = exerciseGeometry(exercise, position);
  return (
    <svg viewBox="0 0 400 300" role="img" aria-label={`${exercise.name}: aktuelle Position und Umriss der Zielposition`}>
      <g stroke="var(--ink)" fill="var(--ink)" strokeLinecap="round" strokeLinejoin="round">
        {equipment.map((shape, i) => <Shape key={i} shape={shape} />)}
      </g>
      <g stroke="var(--gym)" fill="none" strokeLinecap="round">
        {ghost.map((shape, i) => <Shape key={i} shape={{ ...shape, width: shape.width + 5 }} />)}
      </g>
      <g stroke="var(--surface)" fill="none" strokeLinecap="round">
        {ghost.map((shape, i) => <Shape key={i} shape={shape} />)}
      </g>
      <g stroke="var(--figure-far)" fill="var(--figure-far)" strokeLinecap="round" strokeLinejoin="round">
        {bodyFar.map((shape, i) => <Shape key={i} shape={shape} />)}
      </g>
      <g stroke="var(--figure)" fill="var(--figure)" strokeLinecap="round" strokeLinejoin="round">
        {body.map((shape, i) => <Shape key={i} shape={shape} />)}
      </g>
      <Shape shape={{ kind: "line", ...muscle }} stroke="var(--gym)" strokeLinecap="round" />
      <g stroke="var(--ink)" fill="var(--ink)" strokeLinecap="round">
        {detail.map((shape, i) => <Shape key={i} shape={shape} />)}
      </g>
      <circle cx={axis[0]} cy={axis[1]} r="4" fill="var(--surface)" stroke="var(--ink)" strokeWidth="1.5" />
    </svg>
  );
}
