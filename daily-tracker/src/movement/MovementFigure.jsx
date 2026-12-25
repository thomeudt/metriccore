import React from "react";
import { exerciseGeometry } from "./geometry.js";

function Shape({ shape, ...props }) {
  if (shape.kind === "line") {
    return <line x1={shape.from[0]} y1={shape.from[1]} x2={shape.to[0]} y2={shape.to[1]} strokeWidth={shape.width} {...props} />;
  }
  if (shape.kind === "circle") {
    return <circle cx={shape.center[0]} cy={shape.center[1]} r={shape.radius} {...props} />;
  }
  if (shape.kind === "ring") {
    return <circle cx={shape.center[0]} cy={shape.center[1]} r={shape.radius} strokeWidth={shape.width} {...props} fill="none" />;
  }
  return <rect x={shape.x} y={shape.y} width={shape.width} height={shape.height} {...props} />;
}

const TONES = {
  ink: "var(--ink)", figure: "var(--figure)", far: "var(--figure-far)", muscle: "var(--gym)", surface: "var(--surface)",
};

function Layer({ tone, shapes }) {
  if (tone === "axis") return shapes.map((shape, i) => <Shape key={i} shape={shape} fill="var(--surface)" stroke="var(--ink)" strokeWidth="1.5" />);
  // Kontur der Zielposition: erst blau und breiter, dann mit dem Hintergrund gefuellt
  const passes = tone === "ghost" ? [["muscle", 5], ["surface", 0]] : [[tone, 0]];
  return passes.map(([color, extra]) => (
    <g key={color} stroke={TONES[color]} fill={TONES[color]} strokeLinecap="round" strokeLinejoin="round">
      {shapes.map((shape, i) => (
        <Shape key={i} shape={!extra ? shape : shape.kind === "circle" ? { ...shape, radius: shape.radius + extra / 2 } : { ...shape, width: shape.width + extra }} />
      ))}
    </g>
  ));
}

export default function MovementFigure({ exercise, position }) {
  const { layers, equipment, body, bodyFar, ghost, detail, muscle, axis } = exerciseGeometry(exercise, position);
  const label = `${exercise.name}: aktuelle Position und Umriss der Zielposition`;
  if (layers) {
    return (
      <svg viewBox="0 0 400 300" role="img" aria-label={label}>
        {layers.map((layer, i) => <Layer key={i} {...layer} />)}
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 400 300" role="img" aria-label={label}>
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
