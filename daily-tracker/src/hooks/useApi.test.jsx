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
