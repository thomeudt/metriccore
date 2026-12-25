import React from "react";
import { act, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import GoogleLoginButton from "./GoogleLoginButton.jsx";

afterEach(() => { vi.useRealTimers(); delete window.google; });

it("zeigt den Knopf auch, wenn das Google-Skript nach der App laedt", () => {
  vi.useFakeTimers();
  const renderButton = vi.fn();
  const { queryByRole } = render(<GoogleLoginButton clientId="c" onLogin={() => {}} />);
  act(() => vi.advanceTimersByTime(8000));
  expect(queryByRole("alert")).toBeInTheDocument();
  window.google = { accounts: { id: { initialize: vi.fn(), renderButton, prompt: vi.fn() } } };
  act(() => vi.advanceTimersByTime(1000));
  expect(renderButton).toHaveBeenCalledTimes(1);
  expect(queryByRole("alert")).toBeNull();
});
