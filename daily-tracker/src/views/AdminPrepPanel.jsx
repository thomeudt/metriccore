// src/AdminPrepPanel.jsx
import React, { useState } from "react";
import { todayIso } from "../helpers/todayIso.js";

function AdminPrepPanel({
  planJson,
  error,
  onPlanJsonChange,
  onLoadPlan,
  onFetchSavedDayPlan,
  isSavedPlanLoading,
  dayPlanTarget,
  dayPlanDate,
  onDayPlanTargetChange,
  importPreviewCount,
  importMode,
  onImportModeChange,
  onBackupFileChange,
  onImportSubmit,
  onDownloadJson,
  onDownloadLatestJson,
  onDownloadSessionData,
  showSessionV2,
  onOpenSessionV2,
}) {
  const [sessionDate, setSessionDate] = useState(todayIso);
  return (
    <section className="page">
      <div className="page-head"><h1>Daten und Import</h1></div>

      {/* JSON Download */}
      <div className="button-row">
        <button onClick={onDownloadJson}>Alle Einträge herunterladen</button>
        <button onClick={onDownloadLatestJson}>
          Nur neuesten Eintrag herunterladen
        </button>
      </div>
      {showSessionV2 ? (
        <section className="form-section">
          <h2>Experimentelle Sitzungen</h2>
          <p>Nur für synthetische Testdaten, nicht für den produktiven Einsatz.</p>
          <label>Datum für Sitzungstest
            <input type="date" value={sessionDate} onChange={(event) => setSessionDate(event.target.value)} />
          </label>
          <button type="button" disabled={!sessionDate} onClick={() => onOpenSessionV2(sessionDate)}>
            Experimentellen Sitzungseditor öffnen
          </button>
          <p>Der Sitzungsexport enthält alte und neue Pläne und Ist-Tage. Er ist kein Backup:
            Dateien, Übungsbibliothek, Provider-Zuordnungen und weitere App-Daten fehlen.</p>
          <button type="button" onClick={onDownloadSessionData}>Sitzungsdaten exportieren</button>
        </section>
      ) : null}

      {/* DayPlan Import */}
      <section className="form-section">
        <h2>Tagesplan importieren</h2>
        <div className="json-input-section">
          <label htmlFor="plan-json">
            <span style={{ fontWeight: 500, fontSize: "0.85rem" }}>
              Tagesplan als JSON (DAY_PLAN v1)
            </span>
          </label>
          <textarea
            id="plan-json"
            value={planJson}
            onChange={(e) => onPlanJsonChange(e.target.value)}
            placeholder="DAY_PLAN v1 JSON einfügen"
          />
          <button className="primary" onClick={onLoadPlan}>
            Plan laden und erfassen
          </button>
          {error && <p className="error-text">{error}</p>}
        </div>
      </section>

      <section className="form-section">
        <h2>Tagesplan holen</h2>
        <p style={{ marginTop: 8 }}>
          Lade einen gespeicherten Tagesplan.
        </p>

        {/* Zieltag-Auswahl + Button */}
        <div
          style={{
            marginTop: 8,
            display: "flex",
            gap: 12,
            alignItems: "center",
            flexWrap: "wrap",
          }}
        >
          <div className="dayplan-target-toggle">
            <label>
              <input
                type="radio"
                value="today"
                checked={dayPlanTarget === "today"}
                onChange={() => onDayPlanTargetChange("today")}
                disabled={isSavedPlanLoading}
              />
              {" "}Heute
            </label>
            <label style={{ marginLeft: 8 }}>
              <input
                type="radio"
                value="tomorrow"
                checked={dayPlanTarget === "tomorrow"}
                onChange={() => onDayPlanTargetChange("tomorrow")}
                disabled={isSavedPlanLoading}
              />
              {" "}Morgen
            </label>
          </div>

          <button
            type="button"
            onClick={onFetchSavedDayPlan}
            disabled={isSavedPlanLoading}
          >
            {isSavedPlanLoading ? "Tagesplan wird geladen …" : "Gespeicherten Tagesplan holen"}
          </button>

          <small>
            Datum: {dayPlanDate}
          </small>
        </div>

      </section>

      {/* Backup importieren */}
      <section className="form-section">
        <h2>Backup importieren</h2>
        <div className="form-grid">
          <div className="form-group">
            <label>JSON-Datei</label>
            <input
              type="file"
              accept="application/json"
              onChange={onBackupFileChange}
            />
            <small>
              {importPreviewCount > 0
                ? `${importPreviewCount} Einträge erkannt`
                : "Noch keine Datei gewählt"}
            </small>
          </div>
          <div className="form-group">
            <label>Modus</label>
            <select
              value={importMode}
              onChange={(e) => onImportModeChange(e.target.value)}
            >
              <option value="merge">Ergänzen</option>
              <option value="replace">
                Alles löschen und neu einspielen
              </option>
            </select>
          </div>
        </div>
        <button
          type="button"
          onClick={onImportSubmit}
          disabled={importPreviewCount === 0}
        >
          Import starten
        </button>
      </section>
    </section>
  );
}

export default AdminPrepPanel;
