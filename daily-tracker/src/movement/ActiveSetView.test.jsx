import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import ActiveSetView from "./ActiveSetView.jsx";

vi.mock("./exercises.js", () => ({ exercises: [{ id: "reviewed", review: { status: "approved" } }] }));
vi.mock("./MovementFigure.jsx", () => ({ default: () => <svg role="img" aria-label="Bewegung" /> }));

it("keeps approved animations off for reduced motion until explicitly enabled", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  render(<ActiveSetView id="reviewed" name="Übung" tempo="3011" prescription={{ reps: "8-10", load: "40 kg", rir: 2 }}
    startImmediately={false} onClose={() => {}} onComplete={() => {}} canComplete />);
  expect(screen.queryByRole("img", { name: "Bewegung" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Starten" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Animation anzeigen" }));
  expect(screen.getByRole("img", { name: "Bewegung" })).toBeInTheDocument();
  vi.unstubAllGlobals();
});
