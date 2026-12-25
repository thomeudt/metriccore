import React from "react";
import { exercises } from "./exercises.js";
import MovementFigure from "./MovementFigure.jsx";

export default function MovementPreview({ id }) {
  const exercise = exercises.find((item) => item.id === id);
  return <MovementFigure exercise={exercise} position={0} />;
}
