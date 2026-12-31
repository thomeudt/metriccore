import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
