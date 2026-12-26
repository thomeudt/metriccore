import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import RestSetView from "./RestSetView.jsx";

it("keeps counting up and does not invent an extension without a planned rest", () => {
  const onExtend = vi.fn();
  render(<RestSetView rest={{ since: Date.now(), seconds: null }} next={{ name: "Übung" }}
    onExtend={onExtend} onNext={() => {}} onUndo={() => {}} onClose={() => {}} />);
  expect(screen.getByRole("timer")).toHaveTextContent("Pause 0:00");
  const extend = screen.getByRole("button", { name: "+30 s" });
  expect(extend).toBeDisabled();
  fireEvent.click(extend);
  expect(onExtend).not.toHaveBeenCalled();
});
