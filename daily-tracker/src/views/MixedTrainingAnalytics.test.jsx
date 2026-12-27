import React from "react";
import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import MixedTrainingAnalytics from "./MixedTrainingAnalytics.jsx";

it("shows measurement counts only when some rides have missing values", () => {
  const interval = { rides: 3, known_duration_min: 90, duration_count: 3,
    np_w: { average: 180, count: 3 }, drift_pct: { average: 2, count: 2 },
    rpe: { average: null, count: 0 }, strength_sessions: 0, recorded_sets: 0 };
  render(<MixedTrainingAnalytics data={{ week: interval, month: interval }} />);
  const np = screen.getByRole("row", { name: /NP im Schnitt/ });
  expect(within(np).getAllByText("180 W")).toHaveLength(2);
  expect(screen.getAllByText("2 % (2/3)")).toHaveLength(2);
  expect(screen.queryByText(/3\/3/)).not.toBeInTheDocument();
});
