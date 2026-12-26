import React, { useEffect, useRef, useState } from "react";
import DailyCard from "./DailyCard.jsx";
import SessionSummary from "../components/SessionSummary.jsx";
import SessionDayFields from "../components/SessionDayFields.jsx";
import { validateTimelinePage } from "../helpers/sessionTimeline.js";
import { sportLabel, sportTab } from "../helpers/sessionSport.js";

const pageSize = 20;

export default function SessionTimeline({ getJson, onOpenV2, onEditLegacy, onDeleteLegacy }) {
  const [state, setState] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const busy = useRef(false);
  const generation = useRef(0);
  const { items, nextOffset, loading, error } = state?.getJson === getJson && state.refresh === refresh
    ? state : { items: [], nextOffset: null, loading: true, error: "" };

  useEffect(() => {
    const request = ++generation.current;
    busy.current = true;
    getJson(`/v2/sessions/timeline?kind=actual&limit=${pageSize}&offset=0`)
      .then((response) => validateTimelinePage(response, "actual", 0, pageSize))
      .then((response) => {
        if (generation.current !== request) return;
        setState({ getJson, refresh, items: response.items, nextOffset: response.pagination.nextOffset,
          loading: false, error: "" });
      })
      .catch((failure) => {
        if (generation.current === request) setState({ getJson, refresh, items: [], nextOffset: null,
          loading: false, error: String(failure?.message || failure) });
      })
      .finally(() => {
        if (generation.current === request) busy.current = false;
      });
    return () => { generation.current += 1; };
  }, [getJson, refresh]);

  async function loadMore() {
    if (busy.current || nextOffset === null) return;
    busy.current = true;
    setState((previous) => ({ ...previous, loading: true, error: "" }));
    const request = generation.current;
    try {
      const response = validateTimelinePage(await getJson(
        `/v2/sessions/timeline?kind=actual&limit=${pageSize}&offset=${nextOffset}`), "actual", nextOffset, pageSize);
      if (generation.current !== request) return;
      setState((previous) => ({ ...previous, items: [...previous.items, ...response.items],
        nextOffset: response.pagination.nextOffset }));
    } catch (failure) {
      if (generation.current === request) setState((previous) => ({
        ...previous, error: String(failure?.message || failure),
      }));
    } finally {
      if (generation.current === request) {
        busy.current = false;
        setState((previous) => ({ ...previous, loading: false }));
      }
    }
  }

  return (
    <section className="page">
      <div className="page-head"><h1>Verlauf</h1></div>
      <p className="quiet">Alte und neue Einträge werden in ihrem jeweiligen Format angezeigt.
        Bei Änderungen während des Nachladens kann sich die Reihenfolge verschieben.</p>
      <button type="button" disabled={loading} onClick={() => setRefresh((value) => value + 1)}>Verlauf aktualisieren</button>
      {items.map((item) => item.source === "legacy" ? (
        <section key={`legacy-${item.legacy_id}`} className="block">
          <h2>{item.date} · bisheriger Eintrag</h2>
          <DailyCard entry={{ id: item.legacy_id, date: item.date, data: item.data, revision: item.revision }}
            onEdit={onEditLegacy}
            onDelete={async (entry) => {
              await onDeleteLegacy(entry);
              setRefresh((value) => value + 1);
            }} />
        </section>
      ) : (
        <section key={`v2-${item.date}`} className="block">
          <h2>{item.date} · Training</h2>
          {item.data.sessions.length ? item.data.sessions.map((session) => (
            <SessionSummary key={session.session_id} session={session} />
          )) : <p>Keine Einheiten in diesem Tag erfasst.</p>}
          <SessionDayFields kind="actuals" day={item.data} readOnly />
          {item.data.sessions.length ? item.data.sessions.map((session, index) => (
            <button type="button" className="text-button" key={session.session_id}
              aria-label={item.data.sessions.length > 1 ? `${sportLabel(session.sport)} bearbeiten, Einheit ${index + 1}` : undefined}
              onClick={() => onOpenV2(item.date, sportTab(session.sport), session.session_id)}>
              {item.data.sessions.length > 1 ? `${sportLabel(session.sport)} bearbeiten` : "Eintrag bearbeiten"}
            </button>
          )) : <button type="button" className="text-button" onClick={() => onOpenV2(item.date, "morning")}>Eintrag bearbeiten</button>}
        </section>
      ))}
      {loading ? <p>Verlauf wird geladen …</p> : null}
      {error ? <p className="notice is-error" role="alert">Verlauf konnte nicht geladen werden: {error}</p> : null}
      {!loading && nextOffset !== null ? <button type="button" onClick={loadMore}>Ältere Tage laden</button> : null}
      {!loading && error && nextOffset === null ? (
        <button type="button" onClick={() => setRefresh((value) => value + 1)}>Erneut laden</button>
      ) : null}
      {!loading && !error && !items.length ? <p>Keine Tage erfasst.</p> : null}
    </section>
  );
}
