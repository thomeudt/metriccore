import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import IntegrationsSettings from "./IntegrationsSettings.jsx";

vi.mock("qrcode.react", () => ({
  QRCodeSVG: ({ value, title, marginSize, bgColor, fgColor }) => (
    <svg role="img" aria-label={title} data-value={value} data-margin={marginSize} data-bg={bgColor} data-fg={fgColor} />
  ),
}));

vi.mock("../components/GoogleLoginButton.jsx", () => ({
  default: ({ onLogin }) => <button type="button" onClick={() => onLogin("google-credential")}>Verify Google</button>,
}));

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: false, json: async () => ({ code: "connect_not_configured" }),
  })));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderSettings() {
  render(<IntegrationsSettings
    getJson={vi.fn(async () => ({ connected: false, encryptionConfigured: true }))}
    putJson={vi.fn()}
    postJson={vi.fn()}
    deleteJson={vi.fn()}
  />);
}

function syntheticExtendedSummary() {
  return {
    items: [], recovery: { sleeping_hrv_sdnn_median_ms: 42, sleeping_spo2_median_percent: 0 },
    sleep: { total_sleep_minutes: 420, sleep_goal_minutes: null, sleep_deficit_7d_minutes: null,
      sleep_duration_7d_average: 420, sleep_duration_7d_valid_nights: 4 },
    activity: { steps_total: { value: null, observed_value: 30, unit: "count" } },
    body_composition: { body_mass_kg: null, body_fat_percent: 0 },
    baselines: { sleeping_hrv_sdnn_median_ms: [
      { baseline_window_days: 7, baseline_value: null, valid_days: 2 },
      { baseline_window_days: 28, baseline_value: 42, valid_days: 27, deviation_absolute: 1, trend: "stable" },
    ] },
    trends: [{ date: "2027-01-02", recovery: { sleeping_hrv_sdnn_median_ms: null },
      total_sleep_minutes: null, body_mass_kg: null }],
    data_quality: { sample_confidence: { sleeping_hrv_sdnn_median_ms: "limited" },
      sources: { sleeping_hrv_sdnn_median_ms: [{ name: "Synthetic watch" }] },
      latest_by_metric: { sleeping_hrv_sdnn_median_ms: "2027-01-02T05:30:00Z" } },
  };
}

it("shows recorded activity as partial, preserves zero values and switches personal reference windows", async () => {
  const summary = syntheticExtendedSummary();
  const getJson = vi.fn(async (url) => url.includes("daily-summary") ? summary
    : url.includes("/health/status") ? { upload_enabled: true } : { items: [] });
  render(<IntegrationsSettings getJson={getJson} putJson={vi.fn()} />);
  expect(await screen.findByRole("heading", { name: "Last night" })).toBeInTheDocument();
  expect(screen.getByText(/0.0 %/)).toBeInTheDocument();
  expect(screen.getByText(/30 count in recorded intervals/)).toBeInTheDocument();
  expect(screen.getByText(/Limited sample basis/)).toBeInTheDocument();
  expect(screen.getByText(/4\/7 measured nights/)).toBeInTheDocument();
  expect(screen.getByText(/Synthetic watch.*2027-01-02T05:30:00Z/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "7 days" }));
  expect(screen.getByText(/Building reference \(2\/7 valid days\)/)).toBeInTheDocument();
});

it("saves an explicit optional sleep goal through the separate health preferences endpoint", async () => {
  const summary = syntheticExtendedSummary();
  const getJson = vi.fn(async (url) => url.includes("daily-summary") ? summary
    : url.includes("/health/status") ? { upload_enabled: true, summary_capabilities: ["sleep_goal"] } : { items: [] });
  const putJson = vi.fn(async (_url, body) => { summary.sleep.sleep_goal_minutes = body.sleep_goal_minutes; });
  render(<IntegrationsSettings getJson={getJson} putJson={putJson} />);
  const input = await screen.findByLabelText("Individual sleep goal (minutes, optional)");
  fireEvent.change(input, { target: { value: "480" } });
  fireEvent.click(screen.getByRole("button", { name: "Save sleep goal" }));
  await waitFor(() => expect(putJson).toHaveBeenCalledWith("/v1/health/preferences", { sleep_goal_minutes: 480 }));
  expect(await screen.findByText("Individual sleep goal saved.")).toBeInTheDocument();
});

it("renders the server-only QR content, copies the address and offers the iPhone link", async () => {
  const serverUrl = "https://metriccore.example";
  const uri = `com.metriccore.connect:/connect?server=${encodeURIComponent(serverUrl)}`;
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true, json: async () => ({ server_url: serverUrl, client_id: "not-in-the-code" }),
  })));
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { userAgent: "iPhone", clipboard: { writeText } });
  renderSettings();
  const qr = await screen.findByRole("img", { name: /scan to connect your iphone/i });
  expect(qr).toHaveAttribute("data-value", uri);
  expect(qr).toHaveAttribute("data-margin", "4");
  expect(qr).toHaveAttribute("data-bg", "#ffffff");
  expect(qr).toHaveAttribute("data-fg", "#000000");
  expect(screen.getByText(serverUrl)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Open in Connect" })).toHaveAttribute("href", uri);
  expect(fetch).toHaveBeenCalledWith(
    expect.stringMatching(/\/\.well-known\/metriccore-connect$/),
    expect.objectContaining({ credentials: "omit" }),
  );
  expect(fetch.mock.calls[0][0]).not.toContain("/api/.well-known/");
  fireEvent.click(screen.getByRole("button", { name: "Copy server address" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(serverUrl));
  expect(await screen.findByText("Server address copied.")).toBeInTheDocument();
});

it("explains when Connect is not configured", async () => {
  renderSettings();
  expect(await screen.findByText(/ask your server administrator to set up metriccore connect/i)).toBeInTheDocument();
  expect(screen.queryByRole("img", { name: /scan to connect/i })).not.toBeInTheDocument();
});

it("reports loading and copy failures", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
  const rendered = render(<IntegrationsSettings
    getJson={vi.fn(async () => ({}))} putJson={vi.fn()} postJson={vi.fn()} deleteJson={vi.fn()}
  />);
  expect(await screen.findByText("Could not load Connect settings.")).toBeInTheDocument();
  rendered.unmount();
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true, json: async () => ({ server_url: "https://metriccore.example" }),
  })));
  vi.stubGlobal("navigator", {
    userAgent: "Desktop",
    clipboard: { writeText: vi.fn(async () => { throw new Error("denied"); }) },
  });
  renderSettings();
  fireEvent.click(await screen.findByRole("button", { name: "Copy server address" }));
  expect(await screen.findByText("Could not copy the server address.")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Open in Connect" })).not.toBeInTheDocument();
});

it("saves an Intervals.icu key without displaying or retaining the key in the form", async () => {
  let connected = false;
  const getJson = vi.fn(async () => ({
    connected,
    athleteId: connected ? "athlete-1" : "",
    workoutType: "WORKOUT",
    encryptionConfigured: true,
  }));
  const putJson = vi.fn(async () => { connected = true; });
  const postJson = vi.fn(async () => ({ connected: true }));
  const deleteJson = vi.fn(async () => { connected = false; });
  render(<IntegrationsSettings
    getJson={getJson}
    putJson={putJson}
    postJson={postJson}
    deleteJson={deleteJson}
  />);

  fireEvent.change(await screen.findByLabelText("Athlete ID"), { target: { value: "athlete-1" } });
  fireEvent.change(screen.getByLabelText("API key"), { target: { value: "secret-test-key" } });
  fireEvent.click(screen.getByRole("button", { name: "Save integration" }));

  await waitFor(() => expect(putJson).toHaveBeenCalledWith("/integrations/intervals", {
    athleteId: "athlete-1",
    apiKey: "secret-test-key",
    workoutType: "WORKOUT",
  }));
  await screen.findByText(/stored encrypted and is never displayed/);
  expect(screen.getByLabelText("API key").value).toBe("");
  expect(screen.getByText("Connected · Athlete athlete-1")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
  await waitFor(() => expect(postJson).toHaveBeenCalledWith("/integrations/intervals/test", {}));
  expect(screen.getByText("Connection to Intervals.icu succeeded.")).toBeInTheDocument();
});

it("sends a masterplan fingerprint only with explicit account linking", async () => {
  const linkGoogle = vi.fn(async () => ({}));
  render(<IntegrationsSettings
    getJson={vi.fn(async () => ({ connected: false, encryptionConfigured: true }))}
    putJson={vi.fn()}
    postJson={vi.fn()}
    deleteJson={vi.fn()}
    user={{ authMethod: "oidc_browser" }}
    googleEnabled
    googleClientId="test-client"
    onLinkGoogle={linkGoogle}
  />);
  const fingerprint = "a".repeat(64);
  fireEvent.change(screen.getByLabelText("Fingerprint of the Pocket ID masterplan to discard (optional)"), {
    target: { value: fingerprint },
  });
  fireEvent.click(screen.getByRole("button", { name: "Verify Google" }));
  await waitFor(() => expect(linkGoogle).toHaveBeenCalledWith("google-credential", fingerprint));
  expect(screen.getByLabelText("Fingerprint of the Pocket ID masterplan to discard (optional)").value).toBe("");
});

it.each(["status", "observations", "daily-summary"])("clears health data when %s reload fails", async (failure) => {
  let fail = false;
  const getJson = vi.fn(async (url) => {
    if (url === "/integrations/intervals") return { encryptionConfigured: true };
    if (fail && url.includes(`/health/${failure}`)) throw new Error("unavailable");
    if (url.includes("/health/status")) return { upload_enabled: true };
    if (url.includes("/health/observations")) {
      return { items: [{ external_id: "one", metric: "hrv_sdnn", value: 42, start_at: "today" }] };
    }
    return { items: [{ date: "today", measurements: [{ metric: "body_mass", value: 70, unit: "kg" }], missing: [] }] };
  });
  render(<IntegrationsSettings getJson={getJson} putJson={vi.fn(async () => ({}))} />);
  await screen.findByText(/hrv_sdnn · 42/);
  expect(screen.getByText(/body_mass: 70/)).toBeInTheDocument();
  fail = true;
  fireEvent.click(screen.getByRole("button", { name: "Disable uploads" }));
  await screen.findByText("unavailable");
  expect(screen.queryByText(/hrv_sdnn · 42/)).not.toBeInTheDocument();
  expect(screen.queryByText(/body_mass: 70/)).not.toBeInTheDocument();
  expect(screen.getByText("Health data unavailable")).toBeInTheDocument();
});

it("ignores an earlier account's health response after an account change", async () => {
  let resolveStatus;
  const previousGet = vi.fn((url) => {
    if (url === "/integrations/intervals") return Promise.resolve({ encryptionConfigured: true });
    if (url.includes("/health/status")) return new Promise((resolve) => { resolveStatus = resolve; });
    if (url.includes("/health/observations")) {
      return Promise.resolve({ items: [{ external_id: "old", metric: "old_metric", value: 42, start_at: "today" }] });
    }
    return Promise.resolve({ items: [] });
  });
  const nextGet = vi.fn(async (url) => {
    if (url === "/integrations/intervals") return { encryptionConfigured: true };
    if (url.includes("/health/status")) return { upload_enabled: false };
    return { items: [] };
  });
  const { rerender } = render(<IntegrationsSettings getJson={previousGet} user={{ userId: "old" }} />);
  await waitFor(() => expect(resolveStatus).toBeTypeOf("function"));
  rerender(<IntegrationsSettings getJson={nextGet} user={{ userId: "new" }} />);
  await screen.findByText(/Uploads disabled/);
  await act(async () => { resolveStatus({ upload_enabled: true }); });
  expect(screen.getByText(/Uploads disabled/)).toBeInTheDocument();
  expect(screen.queryByText(/Uploads enabled/)).not.toBeInTheDocument();
  expect(screen.queryByText(/old_metric/)).not.toBeInTheDocument();
});
