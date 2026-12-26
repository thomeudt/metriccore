import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import DailyPlanEditor from "./DailyPlanEditor.jsx";
import { newDayPlan } from "../helpers/dayPlanEditor.js";

const date = "2026-03-02";
const dashboard = {
  training_day: { template: { session: "Upper A", notes: "Vorlage" } },
  nutrition: { targets: { protein_g: [150, 170] } },
};
let saved, revision, getJson, putJson, postJson, deleteJson, onDirtyChange, onBusyChange, onClose, onChanged;

beforeEach(() => {
  saved = newDayPlan(date, dashboard);
  saved.gym.targets = [{ exercise: "Rudern", sets: "3x8", load: "40", RIR: "2", tempo: "3010" }];
  saved.nutrition.pre_gym = { desc: "Individuell", examples: ["Mahlzeit"] };
  saved.supps.creatine_5g = true;
  revision = 5;
  getJson = vi.fn(async (path) => {
    if (path.startsWith("/daily-plans/")) return { plan: structuredClone(saved), revision };
    if (path.startsWith("/training/dashboard")) return dashboard;
    if (path.startsWith("/actuals")) return { items: [], pagination: { hasMore: false } };
    if (path.startsWith("/planner")) return { items: [] };
    throw new Error(`Unexpected request ${path}`);
  });
  putJson = vi.fn(async (_path, body) => ({ plan: body.plan ?? body, revision: 6 }));
  postJson = vi.fn();
  deleteJson = vi.fn();
  onDirtyChange = vi.fn();
  onBusyChange = vi.fn();
  onClose = vi.fn();
  onChanged = vi.fn();
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

function show() {
  render(<DailyPlanEditor {...{
    date, getJson, putJson, postJson, deleteJson, onDirtyChange, onBusyChange, onClose, onChanged,
  }} />);
}

describe("daily plan editor", () => {
  it("explains tempo and allows saving unreadable input unchanged", async () => {
    show();
    const input = await screen.findByLabelText("Tempo");
    expect(screen.getByText("Ablassen, Halten, Heben, Halten, z. B. 3010")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "langsam" } });
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText(/Tempo nicht lesbar/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Plan speichern" }));
    await waitFor(() => expect(putJson).toHaveBeenCalledTimes(1));
    expect(putJson.mock.calls[0][1].plan.gym.targets[0].tempo).toBe("langsam");
  });

  it.each([["2026-03-01", false], [date, true]])(
    "loads mixed history and guards a recorded v2 session on %s", async (actualDate, blocked) => {
      const initialGet = getJson.getMockImplementation();
      const item = { date: actualDate, source: "v2", legacy_id: null, revision: 1,
        data: { version: "DAILY_ACTUALS v2", date: actualDate,
          sessions: [{ session_id: "s", sport: "strength", sets: [] }] } };
      getJson.mockImplementation(async (path) => {
        if (path.startsWith("/actuals")) throw Object.assign(new Error("upgrade"), { code: "SESSION_V2_UPGRADE_REQUIRED" });
        if (path.startsWith("/v2/sessions/timeline?")) return {
          kind: "actual", items: [item],
          pagination: { offset: 0, limit: 100, total: 1, hasMore: false, nextOffset: null },
        };
        return initialGet(path);
      });
      show();
      if (blocked) {
        expect(await screen.findByRole("alert")).toHaveTextContent("bereits Training erfasst");
        expect(screen.queryByRole("button", { name: "Plan speichern" })).not.toBeInTheDocument();
      } else {
        expect(await screen.findByRole("button", { name: "Plan speichern" })).toBeEnabled();
      }
    });

  it("preserves nutrition, supplements and disabled gym content when saving", async () => {
    show();
    const gym = await screen.findByLabelText("Gym planen");
    fireEvent.click(gym);
    fireEvent.click(gym);
    fireEvent.change(screen.getByLabelText("Notiz zum Tag"), { target: { value: "Neue Notiz" } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Plan speichern" }));
    await waitFor(() => expect(putJson).toHaveBeenCalledTimes(1));
    const [path, plan, headers] = putJson.mock.calls[0];
    expect(path).toBe(`/daily-plans/${date}`);
    expect(headers).toEqual({ "If-Match": "5" });
    expect(plan).toMatchObject({
      status: "updated", plan_notes: "Neue Notiz", gym: { targets: saved.gym.targets },
      nutrition: saved.nutrition, supps: saved.supps,
    });
  });

  it("keeps the draft on conflict and deliberately overwrites against a fresh revision", async () => {
    putJson.mockRejectedValueOnce(Object.assign(new Error("conflict"), { status: 409, code: "PLAN_REVISION_CONFLICT" }));
    show();
    fireEvent.change(await screen.findByLabelText("Notiz zum Tag"), { target: { value: "Entwurf" } });
    fireEvent.click(screen.getByRole("button", { name: "Plan speichern" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Eingaben sind erhalten");
    expect(screen.getByLabelText("Notiz zum Tag")).toHaveValue("Entwurf");
    revision = 9;
    fireEvent.click(screen.getByRole("button", { name: "Bewusst überschreiben" }));
    await waitFor(() => expect(putJson).toHaveBeenCalledTimes(2));
    expect(putJson.mock.calls[1][1].plan_notes).toBe("Entwurf");
    expect(putJson.mock.calls[1][2]).toEqual({ "If-Match": "9" });
  });

  it("does not offer overwrite when historical fields would be lost", async () => {
    putJson
      .mockRejectedValueOnce(Object.assign(new Error("conflict"), { status: 409, code: "PLAN_REVISION_CONFLICT" }))
      .mockRejectedValueOnce(Object.assign(new Error("blocked"), { status: 409, code: "PLAN_UNKNOWN_FIELDS" }));
    show();
    fireEvent.change(await screen.findByLabelText("Notiz zum Tag"), { target: { value: "Entwurf" } });
    fireEvent.click(screen.getByRole("button", { name: "Plan speichern" }));
    fireEvent.click(await screen.findByRole("button", { name: "Bewusst überschreiben" }));
    expect(await screen.findByText(/historische Zusatzdaten/)).toBeInTheDocument();
    expect(screen.getByLabelText("Notiz zum Tag")).toHaveValue("Entwurf");
    expect(screen.queryByRole("button", { name: "Bewusst überschreiben" })).not.toBeInTheDocument();
  });

  it("saves target edits as revision-checked operations and preserves historical fields", async () => {
    saved.gym.targets[0].vendor = { id: "keep" };
    show();
    fireEvent.change(await screen.findByLabelText("Gewicht"), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Plan speichern" }));
    await waitFor(() => expect(putJson).toHaveBeenCalledTimes(1));
    const [, body, headers] = putJson.mock.calls[0];
    expect(headers).toEqual({ "If-Match": "5" });
    expect(body.targetOperations).toEqual([{ op: "update", index: 0, changes: { load: "50" } }]);
    expect(body.plan.gym.targets[0]).toMatchObject({ load: "50", vendor: { id: "keep" } });
  });

  it("does not replay target operations on a newer revision", async () => {
    putJson.mockRejectedValueOnce(Object.assign(new Error("conflict"), { status: 409, code: "PLAN_REVISION_CONFLICT" }));
    show();
    fireEvent.change(await screen.findByLabelText("Gewicht"), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Plan speichern" }));
    expect(await screen.findByText(/Übungsänderungen müssen nach dem Neuladen/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Bewusst überschreiben" })).not.toBeInTheDocument();
  });

  it("records explicit moves, copies and removals without copying unknown fields", async () => {
    saved.gym.targets[0].vendor = { id: "keep" };
    saved.gym.targets.push({ ...saved.gym.targets[0], exercise: "Kniebeuge", vendor: { id: "other" } });
    show();
    fireEvent.click(await screen.findByText("Rudern"));
    fireEvent.click(screen.getAllByRole("button", { name: "Runter" })[0]);
    fireEvent.click(screen.getByText("Rudern"));
    fireEvent.click(screen.getAllByRole("button", { name: "Duplizieren" }).at(-1));
    expect(screen.getByRole("status")).toHaveTextContent("Zusatzdaten wurden nicht");
    fireEvent.click(screen.getAllByText("Rudern").at(-1));
    fireEvent.click(screen.getAllByRole("button", { name: "Entfernen" }).at(-1));
    fireEvent.click(screen.getByRole("button", { name: "Plan speichern" }));
    await waitFor(() => expect(putJson).toHaveBeenCalledTimes(1));
    const body = putJson.mock.calls[0][1];
    expect(body.targetOperations.map(({ op }) => op)).toEqual(["move", "insert", "remove"]);
    expect(body.targetOperations[1].target).not.toHaveProperty("vendor");
    expect(body.plan.gym.targets.map((target) => target.vendor.id)).toEqual(["other", "keep"]);
  });

  it("does not submit twice while the first save is pending", async () => {
    let finish;
    putJson.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    show();
    const button = await screen.findByRole("button", { name: "Plan speichern" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(putJson).toHaveBeenCalledTimes(1);
    expect(onBusyChange).toHaveBeenCalledWith(true);
    finish({ plan: saved, revision: 6 });
    await waitFor(() => expect(onBusyChange).toHaveBeenLastCalledWith(false));
  });

  it("warns about the weekly template when deleting", async () => {
    deleteJson.mockResolvedValue({ ok: true });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Plan löschen" }));
    await waitFor(() => expect(deleteJson).toHaveBeenCalledWith(`/daily-plans/${date}`, { "If-Match": "5" }));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("Wochenvorlage"));
    expect(onClose).toHaveBeenCalledWith(true);
  });

  it("creates a plan from the template with revision zero and planned status", async () => {
    saved = null;
    revision = 0;
    show();
    expect(await screen.findByDisplayValue("Upper A")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Plan speichern" }));
    await waitFor(() => expect(putJson).toHaveBeenCalledTimes(1));
    expect(putJson.mock.calls[0][1]).toMatchObject({
      status: "planned", plan_notes: "Vorlage",
      gym: { planned: true, session_type: "Upper A" },
      nutrition: { day_targets: { protein_g: 150 } },
    });
    expect(putJson.mock.calls[0][2]).toEqual({ "If-Match": "0" });
  });

  it("keeps the input after a network error", async () => {
    putJson.mockRejectedValueOnce(new Error("offline"));
    show();
    fireEvent.change(await screen.findByLabelText("Notiz zum Tag"), { target: { value: "Mein Entwurf" } });
    fireEvent.click(screen.getByRole("button", { name: "Plan speichern" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("offline");
    expect(screen.getByLabelText("Notiz zum Tag")).toHaveValue("Mein Entwurf");
  });

  it("warns when swapping days with a scheduled workout", async () => {
    const destination = "2026-03-03";
    const defaultGet = getJson.getMockImplementation();
    getJson.mockImplementation(async (path) => {
      if (path === `/daily-plans/${destination}`) return { plan: { ...saved, date: destination }, revision: 12 };
      if (path.startsWith("/planner/")) return { items: [{ date }] };
      return defaultGet(path);
    });
    postJson.mockResolvedValue({});
    show();
    fireEvent.change(await screen.findByLabelText("Zieldatum"), { target: { value: destination } });
    fireEvent.click(screen.getByRole("button", { name: "Verschieben oder tauschen" }));
    await waitFor(() => expect(postJson).toHaveBeenCalledWith(
      `/daily-plans/${date}/move`, { destination, targetRevision: 12, swap: true }, { "If-Match": "5" },
    ));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("Workouts werden nicht mitverschoben"));
  });
});
