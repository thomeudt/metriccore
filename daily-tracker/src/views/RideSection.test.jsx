// src/RideSection.test.jsx
import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import RideSection from "./RideSection.jsx";

function makeRide(overrides = {}) {
  return {
    done: false,
    type: "",
    duration_min: 0,
    NP_W: 0,
    distance_km: 0,
    avg_HR: 0,
    RPE: 0,
    HR_drift_pct: 0,
    notes: "",
    ...overrides,
  };
}

// Helper: finde input/textarea/select innerhalb eines form-group anhand Label-Text
function controlInFormGroup(labelRegex) {
  const labelEl = screen.getByText(labelRegex);
  const group = labelEl.closest(".form-group");
  if (!group) throw new Error("No .form-group for label: " + labelRegex);
  const el = group.querySelector("input, textarea, select");
  if (!el) throw new Error("No control in .form-group for label: " + labelRegex);
  return el;
}

describe("RideSection", () => {
  it("ruft onNestedChange bei done toggle auf", () => {
    const onNestedChange = vi.fn();
    const ride = makeRide({ done: false });

    render(<RideSection ride={ride} onNestedChange={onNestedChange} />);

    const select = controlInFormGroup(/fahrt absolviert\?/i);
    fireEvent.change(select, { target: { value: "true" } });

    expect(onNestedChange).toHaveBeenCalledWith(["ride", "done"], true);
  });

  it("ruft onNestedChange bei type Aenderung auf", () => {
    const onNestedChange = vi.fn();
    const ride = makeRide({ type: "Z2 aerobic" });

    render(<RideSection ride={ride} onNestedChange={onNestedChange} />);

    const input = controlInFormGroup(/art der fahrt/i);
    fireEvent.change(input, { target: { value: "Sweet Spot" } });

    expect(onNestedChange).toHaveBeenCalledWith(["ride", "type"], "Sweet Spot");
  });

  it("ruft onNestedChange bei duration_min auf (int)", () => {
    const onNestedChange = vi.fn();
    const ride = makeRide({ duration_min: 60 });

    render(<RideSection ride={ride} onNestedChange={onNestedChange} />);

    const input = controlInFormGroup(/dauer \(min\)/i);
    fireEvent.change(input, { target: { value: "75" } });

    expect(onNestedChange).toHaveBeenCalledWith(["ride", "duration_min"], 75);
  });

  it("ruft onNestedChange bei NP_W auf (int)", () => {
    const onNestedChange = vi.fn();
    const ride = makeRide({ NP_W: 210 });

    render(<RideSection ride={ride} onNestedChange={onNestedChange} />);

    const input = controlInFormGroup(/np \(w\)/i);
    fireEvent.change(input, { target: { value: "230" } });

    expect(onNestedChange).toHaveBeenCalledWith(["ride", "NP_W"], 230);
  });

  it("ruft onNestedChange bei distance_km auf (float)", () => {
    const onNestedChange = vi.fn();
    const ride = makeRide({ distance_km: 42.5 });

    render(<RideSection ride={ride} onNestedChange={onNestedChange} />);

    const input = controlInFormGroup(/distanz \(km\)/i);
    fireEvent.change(input, { target: { value: "55.2" } });

    expect(onNestedChange).toHaveBeenCalledWith(["ride", "distance_km"], 55.2);
  });

  it("ruft onNestedChange bei avg_HR auf (int)", () => {
    const onNestedChange = vi.fn();
    const ride = makeRide({ avg_HR: 135 });

    render(<RideSection ride={ride} onNestedChange={onNestedChange} />);

    const input = controlInFormGroup(/puls im mittel/i);
    fireEvent.change(input, { target: { value: "140" } });

    expect(onNestedChange).toHaveBeenCalledWith(["ride", "avg_HR"], 140);
  });

  it("ruft onNestedChange bei RPE auf (int)", () => {
    const onNestedChange = vi.fn();
    const ride = makeRide({ RPE: 4 });

    render(<RideSection ride={ride} onNestedChange={onNestedChange} />);

    fireEvent.click(screen.getByRole("button", { name: "RPE 6" }));

    expect(onNestedChange).toHaveBeenCalledWith(["ride", "RPE"], 6);
  });

  it("ruft onNestedChange bei HR_drift_pct auf (float)", () => {
    const onNestedChange = vi.fn();
    const ride = makeRide({ HR_drift_pct: 3.5 });

    render(<RideSection ride={ride} onNestedChange={onNestedChange} />);

    const input = controlInFormGroup(/pulsdrift/i);
    fireEvent.change(input, { target: { value: "4.2" } });

    expect(onNestedChange).toHaveBeenCalledWith(["ride", "HR_drift_pct"], 4.2);
  });

  it("ruft onNestedChange bei notes auf", () => {
    const onNestedChange = vi.fn();
    const ride = makeRide({ notes: "" });

    render(<RideSection ride={ride} onNestedChange={onNestedChange} />);

    const textarea = controlInFormGroup(/notizen zur fahrt/i);
    fireEvent.change(textarea, { target: { value: "Felt good" } });

    expect(onNestedChange).toHaveBeenCalledWith(["ride", "notes"], "Felt good");
  });
});
