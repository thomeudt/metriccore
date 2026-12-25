// src/DailyActualsForm.jsx
import React, { useState } from "react";
import GeneralDataSection from "./GeneralDataSection.jsx";
import BodyMeasurementsSection from "./BodyMeasurementsSection.jsx";
import GymSection from "./GymSection.jsx";
import RideSection from "./RideSection.jsx";
import SuppsSection from "./SuppsSection.jsx";
import NutritionSection from "./NutritionSection.jsx";
import { fmtDayMonth, fmtWeekday, fmtWeekdayShort } from "../helpers/format.js";

const SAVE_TEXT = { saving: "Speichert …", saved: "Gespeichert" };

const TABS = [
  { key: "morning", label: "Morgen" },
  { key: "gym", label: "Gym" },
  { key: "ride", label: "Rad" },
  { key: "food", label: "Essen" },
];

function DailyActualsForm({
  dailyActuals,
  onNestedChange,
  onActualsChange,
  onClose,
  onEstimateMacros,
  isEstimatingMacros,
  nutritionEstimateAvailable,
  onOpenCheckin,
  focus,
  onFocusChange,
  history,
  saveState,
  saveError,
  onSetSaved,
  getJson,
  postJson,
  putJson,
}) {
  const [localTab, setLocalTab] = useState("morning");
  const [restSince, setRestSince] = useState(null);
  if (!dailyActuals) return null;

  const tab = focus ?? localTab;
  const pickTab = onFocusChange ?? setLocalTab;
  const isoDate = dailyActuals.date || "";

  return (
    <div className={`page form-page is-${tab}`}>
      <header className="form-head">
        <button type="button" className="icon-button" aria-label="Schließen" onClick={onClose}>
          <svg viewBox="0 0 22 22" aria-hidden="true"><path d="M3 3l16 16M19 3L3 19" /></svg>
        </button>
        <h1>
          {isoDate ? <><span className="wide-only">{fmtWeekday(isoDate)}, </span><span className="narrow-only">{fmtWeekdayShort(isoDate)}, </span>{fmtDayMonth(isoDate)}</> : "Tag erfassen"}
        </h1>
        <span className="save-state" role="status">{SAVE_TEXT[saveState]}</span>
      </header>

      {saveState === "error" ? (
        <p className="notice is-error" role="alert">
          Speichern nicht vollständig abgeschlossen. Deine Eingaben sind noch hier, lade die Seite nicht neu.{" "}
          {saveError ? <>{saveError}{" "}</> : null}
          <button type="button" className="text-button" onClick={onSetSaved}>Erneut speichern</button>
        </p>
      ) : null}
      {saveState === "conflict" ? (
        <p className="notice is-error" role="alert">
          Der Tag wurde zwischenzeitlich geändert oder bereits angelegt. {saveError}
          Deine Eingaben sind noch hier. Sichere sie und öffne den Tag erneut, um die Änderungen zu vergleichen.
        </p>
      ) : null}
      {saveState === "uncertain" ? (
        <p className="notice is-error" role="alert">
          {saveError} Automatisches Speichern ist gestoppt. Deine Eingaben sind noch hier.
          Sichere sie und öffne den Tag erneut, um den Speicherstand zu prüfen.
        </p>
      ) : null}

      <div className="segmented form-tabs" role="group" aria-label="Bereich">
        {TABS.map((t) => (
          <button key={t.key} type="button" aria-pressed={t.key === tab} onClick={() => pickTab(t.key)}>{t.label}</button>
        ))}
      </div>

      {tab === "morning" ? (
        <>
          <GeneralDataSection dailyActuals={dailyActuals} onNestedChange={onNestedChange} />
          <BodyMeasurementsSection body={dailyActuals.body} onNestedChange={onNestedChange} />
          {onOpenCheckin ? (
            <button type="button" className="secondary wide" onClick={() => onOpenCheckin(isoDate)} disabled={!isoDate}>
              Check-in mit Maßen und Fotos öffnen
            </button>
          ) : null}
        </>
      ) : null}

      {tab === "gym" ? (
        <GymSection gym={dailyActuals.gym} date={isoDate} history={history} onNestedChange={onNestedChange} onActualsChange={onActualsChange} onSetSaved={onSetSaved} onClose={onClose} restSince={restSince} onRestStart={() => setRestSince(Date.now())} getJson={getJson} postJson={postJson} putJson={putJson} />
      ) : null}

      {tab === "ride" ? <RideSection ride={dailyActuals.ride} onNestedChange={onNestedChange} /> : null}

      {tab === "food" ? (
        <>
          <NutritionSection
            nutrition={dailyActuals.nutrition}
            onNestedChange={onNestedChange}
            onEstimateMacros={onEstimateMacros}
            isEstimatingMacros={isEstimatingMacros}
            nutritionEstimateAvailable={nutritionEstimateAvailable}
          />
          <SuppsSection supps={dailyActuals.supps} onNestedChange={onNestedChange} />
        </>
      ) : null}
    </div>
  );
}

export default DailyActualsForm;
