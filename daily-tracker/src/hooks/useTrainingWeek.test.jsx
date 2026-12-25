import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useTrainingWeek } from "./useTrainingWeek.js";

describe("useTrainingWeek", () => {
  it("loads saved plans and all pages of actuals for the displayed week", async () => {
    const getJson = vi.fn(async (path) => {
      if (path.startsWith("/training/dashboard")) return {};
      if (path.startsWith("/daily-plans")) return { items: [{ date: "2026-03-02" }], revisions: { "2026-03-02": 4 } };
      if (path.includes("offset=0")) return { items: [{ id: 1 }], pagination: { hasMore: true, nextOffset: 1 } };
      return { items: [{ id: 2 }], pagination: { hasMore: false } };
    });
    const { result } = renderHook(() => useTrainingWeek(getJson, "2026-03-04"));
    await waitFor(() => expect(result.current.dailyLoading).toBe(false));
    expect(result.current.plans["2026-03-02"]).toEqual({ date: "2026-03-02" });
    expect(result.current.revisions["2026-03-02"]).toBe(4);
    expect(result.current.actuals).toHaveLength(2);
    expect(getJson).toHaveBeenCalledWith("/daily-plans?from=2026-03-02&to=2026-03-08");
  });

  it("exposes a loading error rather than falling back to templates", async () => {
    const getJson = vi.fn(async (path) => {
      if (path.startsWith("/training/dashboard")) return {};
      if (path.startsWith("/daily-plans")) throw new Error("offline");
      return { items: [{ date: "2026-03-02", data: { gym: { done: true } } }], pagination: { hasMore: false } };
    });
    const { result } = renderHook(() => useTrainingWeek(getJson, "2026-03-04"));
    await waitFor(() => expect(result.current.dailyError).toBe("offline"));
    expect(result.current.plans).toBeNull();
    expect(result.current.actuals).toHaveLength(1);
  });
});
