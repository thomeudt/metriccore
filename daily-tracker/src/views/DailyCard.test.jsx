import React from "react";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import DailyCard from "./DailyCard.jsx";

it("shows measured morning and activity data even without completion flags", () => {
  render(<DailyCard entry={{ data: {
    date: "2026-12-20", sleep_h: 8,
    morning_check: { energy: "fit", soreness: "keiner", discomfort: "keine" },
    gym: { done: false, sets: [{ exercise: "Kniebeuge", reps: 8, load: 60 }] },
    ride: { done: false, NP_W: 190, cadence_rpm: 87 },
    notes: "Kurze Notiz",
  } }} />);
  expect(screen.getByText("8 h")).toBeInTheDocument();
  expect(screen.getByText("fit")).toBeInTheDocument();
  expect(screen.getByText("keiner")).toBeInTheDocument();
  expect(screen.getByText("keine")).toBeInTheDocument();
  expect(screen.getByText("Kniebeuge")).toBeInTheDocument();
  expect(screen.getByText("1 × 8 × 60 kg")).toBeInTheDocument();
  expect(screen.getByText("190 W")).toBeInTheDocument();
  expect(screen.getByText("87 rpm")).toBeInTheDocument();
  expect(screen.getByText("Kurze Notiz")).toBeInTheDocument();
});
