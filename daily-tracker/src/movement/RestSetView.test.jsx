import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

it("shows a static image and emphasizes the next exercise only on an exercise change", async () => {
  const props = { rest: { since: Date.now(), seconds: null }, onExtend: () => {}, onNext: () => {}, onUndo: () => {}, onClose: () => {} };
  const { container, rerender } = render(<RestSetView {...props} next={{ name: "Latzug", isNewExercise: true, imageId: "lat-pulldown" }} />);
  expect(screen.getByText("Nächste Übung")).toBeInTheDocument();
  expect(await screen.findByText("Latzug")).toBeInTheDocument();
  await waitFor(() => expect(container.querySelector(".rest-next-image svg")).toBeInTheDocument());
  expect(container.querySelector(".rest-next-image")).toHaveAttribute("aria-hidden", "true");
  rerender(<RestSetView {...props} next={{ name: "Latzug", isNewExercise: false, imageId: "lat-pulldown" }} />);
  expect(screen.getByText("Nächster Satz")).toBeInTheDocument();
  expect(container.querySelector(".rest-next-image")).not.toBeInTheDocument();
  rerender(<RestSetView {...props} next={{ name: "Eigene Übung", isNewExercise: true }} />);
  expect(screen.getByText("Nächste Übung")).toBeInTheDocument();
  expect(container.querySelector(".rest-next-image")).not.toBeInTheDocument();
});
