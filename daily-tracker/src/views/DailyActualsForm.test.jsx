import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import DailyActualsForm from "./DailyActualsForm.jsx";

function makeDummyActuals() {
  return {
    date: "2025-12-07",
    stress: "grün",
    sleep_h: 7.5,
    morning_weight_kg: 89.9,
    day_notes: "",
    body: {},
    gym: {
      done: true,
      session_type: "Upper A Heavy",
      volume_kg: 0,
      sets: [],
      RPE: 7,
      feels: {
        achilles_0_10: 1,
        knee_0_10: 2,
        shoulder_0_10: 0,
      },
      pump_notes: "",
    },
    ride: {
      done: false,
      type: "",
      duration_min: 0,
      NP_W: 0,
      distance_km: 0,
      avg_HR: 0,
      RPE: 0,
      HR_drift_pct: 0,
      notes: "",
    },
    supps: {
      creatin_taken: false,
    },
    nutrition: {
      breakfast_desc: "",
      lunch_desc: "",
      dinner_desc: "",
      snacks_desc: "",
      totals_P_g: 0,
      totals_C_g: 0,
      totals_F_g: 0,
      totals_kcal: null,
    },
  };
}

describe("DailyActualsForm", () => {
  const renderForm = (props) => render(
    <DailyActualsForm dailyActuals={makeDummyActuals()} onNestedChange={() => {}} onActualsChange={() => {}} {...props} />
  );

  it("zeigt den Speicherstand und laesst sich schliessen", () => {
    const onClose = vi.fn();
    renderForm({ onClose, saveState: "saved" });
    expect(screen.getByRole("status")).toHaveTextContent("Gespeichert");
    fireEvent.click(screen.getByRole("button", { name: "Schließen" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("uebernimmt Morgenwerte per Tipp und erlaubt eigene Angaben", () => {
    const onNestedChange = vi.fn();
    renderForm({ onNestedChange });
    fireEvent.click(screen.getByRole("button", { name: "fit" }));
    expect(onNestedChange).toHaveBeenCalledWith(["morning_check", "energy"], "fit");
    fireEvent.click(screen.getAllByRole("button", { name: "anders" })[2]);
    fireEvent.change(screen.getByLabelText("Beschwerden, eigene Angabe"), { target: { value: "Achilles 2/10" } });
    expect(onNestedChange).toHaveBeenCalledWith(["morning_check", "discomfort"], "Achilles 2/10");
  });

  it("zeigt die Makroschaetzung nur wenn sie verfuegbar ist", () => {
    const { rerender } = renderForm({ focus: "food", nutritionEstimateAvailable: false });
    expect(screen.queryByRole("button", { name: /Makros schätzen/ })).not.toBeInTheDocument();
    expect(screen.getByText("Protein (g)")).toBeInTheDocument();
    rerender(<DailyActualsForm dailyActuals={makeDummyActuals()} onNestedChange={() => {}} focus="food" nutritionEstimateAvailable />);
    expect(screen.getByRole("button", { name: /Makros schätzen/ })).toBeInTheDocument();
  });
});
