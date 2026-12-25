import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
