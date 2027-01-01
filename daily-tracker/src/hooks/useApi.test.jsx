import { renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useApi } from "./useApi.js";

afterEach(() => vi.unstubAllGlobals());

it("preserves HTTP status and the server message for every JSON method", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: false, status: 409, headers: { get: () => "application/json" },
    json: async () => ({ error: "Plan wurde geändert", code: "SESSION_V2_UPGRADE_REQUIRED" }),
  })));
  const { result } = renderHook(() => useApi(() => ({})));
  for (const call of [
    () => result.current.getJson("/test"),
    () => result.current.putJson("/test", {}),
    () => result.current.postJson("/test", {}),
    () => result.current.deleteJson("/test"),
  ]) {
    await expect(call()).rejects.toMatchObject({
      status: 409, message: "Plan wurde geändert", code: "SESSION_V2_UPGRADE_REQUIRED",
    });
  }
});

it("sends DELETE JSON bodies and retains header-only DELETE calls", async () => {
  const fetchMock = vi.fn(async (_url, options) => ({
    ok: true,
    headers: { get: () => "application/json" },
    json: async () => ({ ok: true }),
    options,
  }));
  vi.stubGlobal("fetch", fetchMock);
  const { result } = renderHook(() => useApi(() => ({ Authorization: "Bearer synthetic" })));
  await result.current.deleteJson("/health", { confirmed: true, expected_sync_epoch: "epoch" });
  expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "DELETE" });
  expect(fetchMock.mock.calls[0][1].body).toBe(JSON.stringify({
    confirmed: true,
    expected_sync_epoch: "epoch",
  }));
  await result.current.deleteJson("/plan", { "If-Match": "\"1\"" });
  expect(fetchMock.mock.calls[1][1].body).toBeUndefined();
  expect(fetchMock.mock.calls[1][1].headers).toMatchObject({ "If-Match": "\"1\"" });
});
