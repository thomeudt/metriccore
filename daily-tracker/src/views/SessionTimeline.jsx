import React, { useEffect, useRef, useState } from "react";
import DailyCard from "./DailyCard.jsx";
import { validateTimelinePage } from "../helpers/sessionTimeline.js";
import { displaySessions } from "../helpers/mixedDayDisplay.js";

const pageSize = 20;

export default function SessionTimeline({ getJson, onOpenV2, onEditLegacy, onDeleteLegacy }) {
  const [state, setState] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [filter, setFilter] = useState("all");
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

  const days = new Map();
  for (const item of items) {
    if (!days.has(item.date)) days.set(item.date, []);
    days.get(item.date).push(item);
  }
  const visible = [...days].filter(([, entries]) => filter === "all" ||
    displaySessions([], entries, null).some((session) => session.sport === filter));
  return (
    <section className="page">
      <div className="page-head"><h1>Verlauf</h1></div>
      <div className="segmented history-filter" role="group" aria-label="Verlauf filtern">
        {[["all", "Alle"], ["gym", "Gym"], ["ride", "Rad"]].map(([value, name]) =>
          <button type="button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{name}</button>)}
      </div>
      <div className="daily-list">{visible.map(([date, entries]) => {
        const remove = async (entry) => {
          await onDeleteLegacy(entry);
          setRefresh((value) => value + 1);
        };
        return entries.length === 1 && entries[0].source === "legacy"
          ? <DailyCard key={date} entry={{ id: entries[0].legacy_id, date, data: entries[0].data, revision: entries[0].revision }}
            onEdit={onEditLegacy} onDelete={remove} />
          : <DailyCard key={date} items={entries} onEdit={onEditLegacy} onDelete={remove} onOpenV2={onOpenV2} />;
      })}</div>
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
