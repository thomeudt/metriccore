// src/GymSection.test.jsx
import React from "react";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import GymSection from "./GymSection.jsx";

function makeGym(overrides = {}) {
  return {
    done: true,
    session_type: "Upper A Heavy",
    volume_kg: 1234,
    sets: [
      {
        exercise: "DB Incline Press",
        planned_reps: "6-8",
        planned_load: "25kg",
        reps: 8,
        load: 22.5,
        RIR: 2,
        tempo: "3010",
      },
    ],
    RPE: 7,
    feels: {
      achilles_0_10: 1,
      knee_0_10: 2,
      shoulder_0_10: 0,
    },
    pump_notes: "",
    ...overrides,
  };
}

// Helper: finde input innerhalb einer Tabellenzelle anhand data-label
function inputInCell(labelText) {
  const cell = document.querySelector(`td[data-label="${labelText}"]`);
  if (!cell) throw new Error(`Cell not found for data-label="${labelText}"`);
  const input = cell.querySelector("input");
  if (!input) throw new Error(`Input not found in cell data-label="${labelText}"`);
  return input;
}

// Helper: finde input in einem form-group anhand des Label-Textes
function inputInFormGroup(labelRegex) {
  const labelEl = screen.getByText(labelRegex);
  const group = labelEl.closest(".form-group");
  if (!group) throw new Error("No .form-group found for label: " + labelRegex);
  const input = group.querySelector("input, textarea, select");
  if (!input) throw new Error("No form control found in .form-group for label: " + labelRegex);
  return input;
}

describe("GymSection", () => {
  it("zeigt Volumen-Feld readOnly an und uebernimmt Wert aus Props", () => {
    const gym = makeGym({ volume_kg: 999 });

    render(
      <GymSection
        gym={gym}
        onNestedChange={() => {}}
        onActualsChange={() => {}}
      />
    );

    expect(screen.getByText(/volumen \(kg\)/i)).toBeInTheDocument();

    const volInput = screen.getByDisplayValue("999");
    expect(volInput).toBeInTheDocument();
    expect(volInput).toHaveAttribute("readonly");
  });

  it("ruft onNestedChange bei done toggle auf", () => {
    const onNestedChange = vi.fn();
    const gym = makeGym({ done: true });

    render(
      <GymSection
        gym={gym}
        onNestedChange={onNestedChange}
        onActualsChange={() => {}}
      />
    );

    const select = screen.getByDisplayValue("Ja");
    fireEvent.change(select, { target: { value: "false" } });

    expect(onNestedChange).toHaveBeenCalledWith(["gym", "done"], false);
  });

  it("ruft onNestedChange bei session_type Aenderung auf", () => {
    const onNestedChange = vi.fn();
    const gym = makeGym({ session_type: "Upper A Heavy" });

    render(
      <GymSection
        gym={gym}
        onNestedChange={onNestedChange}
        onActualsChange={() => {}}
      />
    );

    const input = screen.getByDisplayValue("Upper A Heavy");
    fireEvent.change(input, { target: { value: "Upper B Pump" } });

    expect(onNestedChange).toHaveBeenCalledWith(
      ["gym", "session_type"],
      "Upper B Pump"
    );
  });

  it("ruft onActualsChange fuer Set-Felder auf (reps/load/RIR/tempo)", () => {
    const onActualsChange = vi.fn();
    const gym = makeGym();

    render(
      <GymSection
        gym={gym}
        onNestedChange={() => {}}
        onActualsChange={onActualsChange}
      />
    );

    // reps
    const repsInput = inputInCell("Wdh.");
    fireEvent.change(repsInput, { target: { value: "10" } });
    expect(onActualsChange).toHaveBeenCalledWith("gym", "sets", { reps: 10 }, 0);

    // load
    const loadInput = inputInCell("Last (kg)");
    fireEvent.change(loadInput, { target: { value: "23" } });
    expect(onActualsChange).toHaveBeenCalledWith("gym", "sets", { load: 23 }, 0);

    // RIR (hier war vorher die Kollision mit Knie=2)
    const rirInput = inputInCell("RIR");
    fireEvent.change(rirInput, { target: { value: "1.5" } });
    expect(onActualsChange).toHaveBeenCalledWith("gym", "sets", { RIR: 1.5 }, 0);

    // tempo
    const tempoInput = inputInCell("Tempo");
    fireEvent.change(tempoInput, { target: { value: "2111" } });
    expect(onActualsChange).toHaveBeenCalledWith("gym", "sets", { tempo: "2111" }, 0);
  });

  it("ruft onNestedChange fuer RPE und feels Felder auf", () => {
    const onNestedChange = vi.fn();
    const gym = makeGym();

    render(
      <GymSection
        gym={gym}
        onNestedChange={onNestedChange}
        onActualsChange={() => {}}
      />
    );

    // RPE
    const rpeInput = inputInFormGroup(/rpe \(0-10\)/i);
    fireEvent.change(rpeInput, { target: { value: "8.5" } });
    expect(onNestedChange).toHaveBeenCalledWith(["gym", "RPE"], 8.5);

    // Achilles
    const achInput = inputInFormGroup(/achilles \(0-10\)/i);
    fireEvent.change(achInput, { target: { value: "3" } });
    expect(onNestedChange).toHaveBeenCalledWith(
      ["gym", "feels", "achilles_0_10"],
      3
    );

    // Knie (hier war vorher die Kollision mit RIR=2)
    const kneeInput = inputInFormGroup(/knie \(0-10\)/i);
    fireEvent.change(kneeInput, { target: { value: "4" } });
    expect(onNestedChange).toHaveBeenCalledWith(
      ["gym", "feels", "knee_0_10"],
      4
    );

    // Schulter
    const shoulderInput = inputInFormGroup(/schulter \(0-10\)/i);
    fireEvent.change(shoulderInput, { target: { value: "2" } });
    expect(onNestedChange).toHaveBeenCalledWith(
      ["gym", "feels", "shoulder_0_10"],
      2
    );
  });

  it("ruft onNestedChange fuer pump_notes auf", () => {
    const onNestedChange = vi.fn();
    const gym = makeGym({ pump_notes: "" });

    render(
      <GymSection
        gym={gym}
        onNestedChange={onNestedChange}
        onActualsChange={() => {}}
      />
    );

    // Label ist nicht verknuepft -> innerhalb des form-group greifen
    const pumpTextarea = inputInFormGroup(/pump/i);
    fireEvent.change(pumpTextarea, { target: { value: "Good pump" } });

    expect(onNestedChange).toHaveBeenCalledWith(
      ["gym", "pump_notes"],
      "Good pump"
    );
  });
});
