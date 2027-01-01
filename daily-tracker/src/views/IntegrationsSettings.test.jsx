import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import IntegrationsSettings from "./IntegrationsSettings.jsx";

vi.mock("../components/GoogleLoginButton.jsx", () => ({
  default: ({ onLogin }) => <button type="button" onClick={() => onLogin("google-credential")}>Verify Google</button>,
}));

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
