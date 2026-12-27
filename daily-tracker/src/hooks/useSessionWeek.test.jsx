import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useSessionWeek } from "./useSessionWeek.js";
import { getWeekDates } from "../helpers/format.js";

function response(from) {
  const dates = getWeekDates(from);
  return { from: dates[0], to: dates[6], plans: [], actuals: [],
    byDate: Object.fromEntries(dates.map((date) => [date, null])) };
}

it("caches weeks and invalidates them after a mutation or a change of user", async () => {
  const getJson = vi.fn(async (path) => response(new URLSearchParams(path.split("?")[1]).get("from")));
  const { result, rerender } = renderHook(({ date, version, api }) => useSessionWeek(api, date, version),
    { initialProps: { date: "2026-03-02", version: 0, api: getJson } });
  await waitFor(() => expect(result.current.loading).toBe(false));
  rerender({ date: "2026-03-09", version: 0, api: getJson });
  await waitFor(() => expect(result.current.data?.from).toBe("2026-03-09"));
  rerender({ date: "2026-03-02", version: 0, api: getJson });
  expect(result.current.data.from).toBe("2026-03-02");
  expect(getJson).toHaveBeenCalledTimes(2);
  rerender({ date: "2026-03-02", version: 1, api: getJson });
  await waitFor(() => expect(getJson).toHaveBeenCalledTimes(3));
  const otherUser = vi.fn(async (path) => response(new URLSearchParams(path.split("?")[1]).get("from")));
  rerender({ date: "2026-03-02", version: 1, api: otherUser });
  await waitFor(() => expect(otherUser).toHaveBeenCalledTimes(1));
});

it("never displays or caches a late response from a previously selected week", async () => {
  let resolveFirst;
  const getJson = vi.fn((path) => path.includes("2026-03-02")
    ? new Promise((resolve) => { resolveFirst = resolve; })
    : Promise.resolve(response("2026-03-09")));
  const { result, rerender } = renderHook(({ date }) => useSessionWeek(getJson, date),
    { initialProps: { date: "2026-03-02" } });
  rerender({ date: "2026-03-09" });
  await waitFor(() => expect(result.current.data?.from).toBe("2026-03-09"));
  await act(async () => resolveFirst(response("2026-03-02")));
  expect(result.current.data.from).toBe("2026-03-09");
  rerender({ date: "2026-03-02" });
  expect(result.current.loading).toBe(true);
  expect(getJson).toHaveBeenCalledTimes(3);
});
