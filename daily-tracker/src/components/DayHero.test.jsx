import React from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import DayHero from "./DayHero.jsx";

it("opens the selected session in its own tab and collapses exercises after the fourth", () => {
  const onStartEntry = vi.fn();
  render(<DayHero day={{ iso: "2026-01-05", sessions: [{
    source: "v2", sport: "gym", sessionId: "session", shape: "outline", state: "Begonnen",
    title: "Krafttraining", action: "Weiter eintragen", exercises: Array.from({ length: 5 }, (_, i) =>
      ({ name: `Übung ${i + 1}`, text: "noch keine Sätze eingetragen" })),
  }] }} onStartEntry={onStartEntry} onShiftDay={vi.fn()} />);
  expect(screen.getByText("Übung 1")).toBeVisible();
  expect(screen.getByText("Übung 5")).not.toBeVisible();
  fireEvent.click(screen.getByText("1 weitere Übung"));
  expect(screen.getByText("Übung 5")).toBeVisible();
  fireEvent.click(within(screen.getByRole("heading", { name: "Krafttraining" }).closest("section"))
    .getByRole("button", { name: "Weiter eintragen" }));
  expect(onStartEntry).toHaveBeenCalledWith("2026-01-05", "gym", "session");
});
