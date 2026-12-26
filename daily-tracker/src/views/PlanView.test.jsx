import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import PlanView from "./PlanView.jsx";
import { useTrainingWeek } from "../hooks/useTrainingWeek.js";

vi.mock("../hooks/useTrainingWeek.js", () => ({ useTrainingWeek: vi.fn() }));
vi.mock("../components/PlanSelector.jsx", () => ({ default: () => null }));

const date = "2026-03-02";

function showPlan(dashboard) {
  useTrainingWeek.mockReturnValue({ dates: [date], byDate: { [date]: dashboard }, error: "", loading: false });
  render(<PlanView date={date} />);
}

describe("PlanView", () => {
  it("keeps strategic planning visible and opens mixed session days", async () => {
    useTrainingWeek.mockReturnValue({
      dates: [date], byDate: { [date]: { macro_phase: { name: "Aufbau" } } },
      error: "", loading: false, dailyError: "upgrade", dailyErrorCode: "SESSION_V2_UPGRADE_REQUIRED",
    });
    const getJson = vi.fn(async (path) => {
      const kind = new URLSearchParams(path.split("?")[1]).get("kind");
      const data = kind === "plan"
        ? { version: "DAY_PLAN v2", date, sessions: [{ session_id: "p", sport: "strength", exercises: [] }] }
        : { version: "DAILY_ACTUALS v2", date, sessions: [] };
      return { kind, items: [{ date, source: "v2", legacy_id: null, revision: 1, data }],
        pagination: { offset: 0, limit: 100, total: 1, hasMore: false, nextOffset: null } };
    });
    const onStartEntry = vi.fn();
    render(<PlanView date={date} getJson={getJson} onStartEntry={onStartEntry} onOpenHistory={vi.fn()} />);
    expect(screen.getByText("Aufbau")).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: `Training für ${date} erfassen` }));
    expect(onStartEntry).toHaveBeenCalledWith(date, "gym", "p");
  });

  it("shows the FTP target in the existing phase panel", () => {
    showPlan({
      snapshot: { ftp_target: 255 },
      macro_phase: { name: "Aufbau", start_date: "2026-03-01", end_date: "2026-03-31" },
    });
    expect(screen.getByText("Aufbau")).toBeInTheDocument();
    expect(screen.getByText("FTP-Ziel: 255 W")).toBeInTheDocument();
  });

  it("shows a target even without an active phase", () => {
    showPlan({ snapshot: { ftp_target: 240 } });
    expect(screen.getByText("FTP-Ziel")).toBeInTheDocument();
    expect(screen.getByText("240 W")).toBeInTheDocument();
  });

  it("omits missing targets and competitions", () => {
    showPlan({ snapshot: { ftp_target: null } });
    expect(screen.queryByText(/FTP-Ziel/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Wettkämpfe/)).not.toBeInTheDocument();
  });

  it("shows only valid upcoming competitions in date order with the matching sport symbols", () => {
    showPlan({ performance_goals: { competitions: [
      { name: "Später", date: "2026-04-15", sport: "gym" },
      { name: "Heute", date: "2026-03-02", sport: "bike" },
      { name: "Vergangen", date: "2026-03-01", sport: "bike" },
      { name: "Ungültig", date: "2026-02-30", sport: "gym" },
      { name: "", date: "2026-03-05" },
    ] } });
    expect(screen.getByRole("heading", { name: "Kommende Wettkämpfe" })).toBeInTheDocument();
    const items = screen.getAllByRole("listitem").filter((item) =>
      item.closest(".competition-list"));
    expect(items.map((item) => item.querySelector("span").textContent)).toEqual(["Heute", "Später"]);
    expect(items[0].querySelector("circle")).not.toBeNull();
    expect(items[1].querySelector("rect")).not.toBeNull();
    expect(screen.queryByText("Vergangen")).not.toBeInTheDocument();
    expect(screen.queryByText("Ungültig")).not.toBeInTheDocument();
  });

  it("omits the competition section when no upcoming entries are valid", () => {
    showPlan({ performance_goals: { competitions: [
      { name: "Vergangen", date: "2026-03-01" },
      { name: "Ungültig", date: "2026-02-30" },
    ] } });
    expect(screen.queryByText(/Wettkämpfe/)).not.toBeInTheDocument();
  });
});
