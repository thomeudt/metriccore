import React from "react";
import { daysBetweenIso, fmtDayMonth, fmtNum, isoDay, toNumber } from "../helpers/format.js";

export default function CheckInCard({ date, status, loading, error, onOpen }) {
  const measured = !!status?.measurements?.exists;
  const m = status?.measurements?.summary || null;
  const photos = status?.photos?.count || 0;
  const last = status?.last_checkin_date || status?.last_measurement_date || null;
  const daysSince = last ? daysBetweenIso(last, date) : null;

  // Sonntags wird ein vollstaendiger Check-in erwartet
  const complete = measured && photos === 4;
  const due = !!date && isoDay(date).getUTCDay() === 0 && !complete;

  const values = [
    ["Gewicht", m?.weight_kg, "kg"],
    ["Taille", m?.waist_narrow_cm, "cm"],
    ["Bauchnabel", m?.navel_cm, "cm"],
  ].filter(([, v]) => toNumber(v) !== null);

  // Ausserhalb des Sonntags reicht ein Verweis
  if (!due && !measured && !photos && !error) {
    return (
      <section className="block">
        <button type="button" className="link-row" onClick={onOpen}>
          <span><strong>Check-in</strong><small>{last && daysSince > 0 ? `Zuletzt vor ${daysSince} ${daysSince === 1 ? "Tag" : "Tagen"}` : "Sonntags fällig"}</small></span>
          <svg className="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 2l6 6-6 6" /></svg>
        </button>
      </section>
    );
  }

  return (
    <section className="block">
      <div className="block-head">
        <h2>Check-in</h2>
        <span className={due ? "is-due" : "quiet"}>{complete ? "vollständig" : due ? "fällig" : "sonntags"}</span>
      </div>
      <div className="block-body">
        {loading ? <p className="quiet">Check-in wird geladen …</p> : null}
        {error ? <p className="notice is-error">Der Check-in-Status konnte nicht geladen werden ({error}).</p> : null}
        {!loading && !error ? (
          <>
            {values.length ? (
              <dl className="facts">
                {values.map(([label, v, unit]) => (
                  <div key={label}><dt>{label}</dt><dd>{fmtNum(v)} {unit}</dd></div>
                ))}
              </dl>
            ) : null}
            <p className="quiet">
              {measured ? "Messwerte gespeichert" : "Messwerte fehlen"}, {photos} von 4 Fotos.{" "}
              {last && daysSince > 0
                ? `Zuletzt am ${fmtDayMonth(last)}, vor ${daysSince} ${daysSince === 1 ? "Tag" : "Tagen"}.`
                : null}
            </p>
          </>
        ) : null}
        <button type="button" className={`${due ? "primary" : "secondary"} wide`} onClick={onOpen}>Check-in öffnen</button>
      </div>
    </section>
  );
}
