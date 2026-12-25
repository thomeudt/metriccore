import React, { useRef, useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import MovementDialog from "./MovementDialog.jsx";

vi.mock("./MovementView.jsx", () => new Promise(() => {}));

it("keeps the loading dialog accessible and the background inert", () => {
  function Harness() {
    const [open, setOpen] = useState(true);
    const trigger = useRef(null);
    return <div className="App">
      <button ref={trigger}>Öffnen</button>
      {open && <MovementDialog id="leg-extension" name="Beinstrecker" onClose={() => setOpen(false)} returnFocusRef={trigger} />}
    </div>;
  }
  render(<Harness />);
  expect(screen.getByRole("status")).toHaveTextContent("Bewegung wird geladen");
  expect(document.querySelector(".App")).toHaveAttribute("inert");
  expect(screen.getByRole("button", { name: "Zurück zum Satz" })).toHaveFocus();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Öffnen" })).toHaveFocus();
  expect(document.querySelector(".App")).not.toHaveAttribute("inert");
});
