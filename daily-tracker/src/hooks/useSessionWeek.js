import { useEffect, useMemo, useState } from "react";
import { getWeekDates } from "../helpers/format.js";
import { validateTimelinePage } from "../helpers/sessionTimeline.js";

function validateWeek(data, from, to) {
  if (!data || data.from !== from || data.to !== to || !Array.isArray(data.plans) ||
      !Array.isArray(data.actuals) || !data.byDate || typeof data.byDate !== "object" ||
      getWeekDates(from).some((day) => !Object.hasOwn(data.byDate, day))) {
    throw new Error("Ungültige Wochendaten.");
  }
  for (const [kind, items] of [["plan", data.plans], ["actual", data.actuals]]) {
    const limit = Math.max(100, items.length);
    validateTimelinePage({ kind, items, pagination: {
      offset: 0, limit, total: items.length, hasMore: false, nextOffset: null,
    } }, kind, 0, limit);
    if (items.some((item) => item.date < from || item.date > to)) throw new Error("Ungültiger Wochenzeitraum.");
  }
  return data;
}

export function useSessionWeek(getJson, anchor, version = 0, enabled = true) {
  const [state, setState] = useState(null);
  const cache = useMemo(() => ({ getJson, version, weeks: new Map() }), [getJson, version]);
  const dates = getWeekDates(anchor);
  const from = dates[0], to = dates[6];
  const cached = cache.weeks.get(from);
  useEffect(() => {
    if (!enabled || cached) return undefined;
    let active = true;
    getJson(`/v2/sessions/week?from=${from}&to=${to}`)
      .then((response) => validateWeek(response, from, to))
      .then((data) => {
        if (!active) return;
        cache.weeks.set(from, data);
        setState({ from, cache, data, error: "" });
      })
      .catch((error) => {
        if (active) {
          setState({ from, cache, data: null, error: String(error?.message || error) });
        }
      });
    return () => { active = false; };
  }, [getJson, from, to, cached, cache, enabled]);
  const current = state?.from === from && state.cache === cache ? state : null;
  return { dates, data: cached || current?.data || null, error: current?.error || "",
    loading: !cached && !current };
}
