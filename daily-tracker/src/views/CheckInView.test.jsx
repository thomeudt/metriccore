import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CheckInView from "./CheckInView";
import { redactPhotoFile } from "../utils/faceRedaction";

vi.mock("../utils/faceRedaction", () => ({ redactPhotoFile: vi.fn() }));

const date = "2026-01-15";

function renderCheckIn(items = []) {
  const withApi = (route) => "/api" + route;
  const authHeaders = () => ({ Authorization: "Bearer test-session" });
  const getJson = async (route) => {
    if (route.startsWith("/checkin/status")) return { date, measurements: { exists: true } };
    if (route.startsWith("/photos")) return { items };
    return { item: { date } };
  };
  return render(<CheckInView {...{ withApi, authHeaders, getJson, initialDate: date }} />);
}

describe("check-in photo privacy", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    vi.stubGlobal("URL", Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => "blob:private-photo"),
      revokeObjectURL: vi.fn(),
    }));
  });

  afterEach(() => {
    vi.resetAllMocks();
    vi.unstubAllGlobals();
  });

  it("uses the current session to retrieve photos and frees the preview on exit", async () => {
    fetch.mockResolvedValue({ ok: true, blob: async () => new Blob([], { type: "image/png" }) });
    const { unmount } = renderCheckIn([{ date, kind: "front", path: "photos/1/content" }]);
    expect(await screen.findByRole("img", { name: "Vorderansicht" })).toHaveAttribute("src", "blob:private-photo");
    expect(fetch).toHaveBeenCalledWith("/api/photos/1/content", expect.objectContaining({
      headers: { Authorization: "Bearer test-session" },
      cache: "no-store",
    }));
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:private-photo");
  });

  it("does not submit a photo if client-side redaction fails", async () => {
    redactPhotoFile.mockRejectedValue(new Error("Kein Gesicht sicher erkannt."));
    const { container } = renderCheckIn();
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Foto hochladen" })).toHaveLength(4));
    fireEvent.change(container.querySelector('input[type="file"]'), {
      target: { files: [new File(["fixture"], "fixture.jpg", { type: "image/jpeg" })] },
    });
    expect(await screen.findByText("Kein Gesicht sicher erkannt.")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
});
