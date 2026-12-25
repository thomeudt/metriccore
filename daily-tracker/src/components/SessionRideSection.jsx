import React from "react";
import RideSection from "../views/RideSection.jsx";

const numericFields = ["NP_W", "distance_km", "avg_HR", "HR_drift_pct", "HF_drift_pct", "RPE"];

export default function SessionRideSection({ session, onUpdate }) {
  const measured = session.measured;
  const compatible = (measured == null || (typeof measured === "object" && !Array.isArray(measured))) &&
    numericFields.every((field) => measured?.[field] == null ||
      (typeof measured[field] === "number" && Number.isFinite(measured[field]))) &&
    (measured?.type == null || typeof measured.type === "string") &&
    (measured?.HR_drift_pct == null || measured?.HF_drift_pct == null ||
      measured.HR_drift_pct === measured.HF_drift_pct);
  if (!compatible) return <p className="notice is-error" role="alert">
    Die gespeicherten Fahrtwerte haben ein unbekanntes Format und können hier nicht bearbeitet werden.
  </p>;
  const ride = {
    type: measured?.type ?? "", duration_min: session.duration_min,
    NP_W: measured?.NP_W, distance_km: measured?.distance_km, avg_HR: measured?.avg_HR,
    HR_drift_pct: measured?.HR_drift_pct ?? measured?.HF_drift_pct, RPE: measured?.RPE, notes: session.notes,
  };
  return <RideSection ride={ride} explicitValues onNestedChange={([, field], value) => {
    onUpdate((target) => {
      if (field === "duration_min" || field === "notes") target[field] = value;
      else {
        target.measured ??= {};
        if (field === "HR_drift_pct" && target.measured.HR_drift_pct == null && target.measured.HF_drift_pct != null) {
          target.measured.HF_drift_pct = value;
        } else {
          target.measured[field] = value;
          if (field === "HR_drift_pct" && target.measured.HF_drift_pct != null) target.measured.HF_drift_pct = value;
        }
      }
    });
  }} />;
}
