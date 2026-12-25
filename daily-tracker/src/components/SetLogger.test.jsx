import React, { useEffect, useState } from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { expect, it } from "vitest";
import SetLogger from "./SetLogger.jsx";

const open = (exercise, planned_load = "") => ({ exercise, planned_reps: "8-10", planned_load, reps: "", load: "", RIR: "", tempo: "" });
const history = [{ id: 1, date: "2026-12-18", data: { date: "2026-12-18", gym: { sets: [{ exercise: "Rudern", reps: 12, load: 54, RIR: 2 }] } } }];
let current;
const record = (gym) => { current = gym; };

function Harness({ sets, onState }) {
  const [gym, setGym] = useState({ done: false, sets });
  useEffect(() => onState(gym), [gym, onState]);
  return (
    <SetLogger
      gym={gym}
      date="2026-12-24"
      history={history}
      onNestedChange={([, field], value) => setGym((g) => ({ ...g, [field]: value }))}
      onActualsChange={(_, __, patch, i) => setGym((g) => ({ ...g, sets: g.sets.map((s, k) => (k === i ? { ...s, ...patch } : s)) }))}
    />
  );
}

it("schlaegt Planwerte vor, uebernimmt den vorherigen Satz und nimmt Saetze zurueck", () => {
  render(<Harness onState={record} sets={[open("Beinpresse", "148.5kg"), open("Beinpresse", "148.5kg"), open("Rudern")]} />);
  expect(screen.getByLabelText("Gewicht")).toHaveValue(148.5);
  expect(screen.getByLabelText("Wiederholungen")).toHaveValue(8);

  fireEvent.click(screen.getByRole("button", { name: "Gewicht erhöhen" }));
  fireEvent.click(screen.getByRole("button", { name: "2" }));
  fireEvent.click(screen.getByRole("button", { name: "Satz fertig" }));
  expect(current.done).toBe(true);
  expect(current.sets[0]).toMatchObject({ reps: 8, load: 151, RIR: 2 });
  expect(screen.getByLabelText("Gewicht")).toHaveValue(151);

  fireEvent.click(screen.getByRole("button", { name: "Satz fertig" }));
  expect(screen.getByRole("heading", { name: "Rudern" })).toBeInTheDocument();
  expect(screen.getByLabelText("Gewicht")).toHaveValue(54); // letztes Mal

  fireEvent.click(screen.getByRole("button", { name: "Letzten Satz zurücknehmen" }));
  expect(current.sets[1]).toMatchObject({ reps: "", load: "" });
});

it("legt ohne Plan eine erste Uebung an", () => {
  render(<Harness onState={record} sets={[]} />);
  fireEvent.change(screen.getByLabelText("Weitere Übung"), { target: { value: "Rudern" } });
  fireEvent.click(screen.getByRole("button", { name: "Hinzufügen" }));
  expect(current.sets).toHaveLength(1);
  expect(screen.getByRole("heading", { name: "Rudern" })).toBeInTheDocument();
});
