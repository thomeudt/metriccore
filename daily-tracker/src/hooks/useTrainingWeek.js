// Laedt das Trainings-Dashboard fuer alle Tage der Woche und behaelt es im Speicher
import { useEffect, useRef, useState } from "react";
import { getWeekDates } from "../helpers/format.js";
import { getTrainingDashboard } from "../helpers/trainingDashboard.js";

function normalizeTrainingDashboard(raw) {
  if (!raw || typeof raw !== "object") return {};
  const td = raw.training_day || {};
  const template = td.template || {
    type: td.type ?? null,
    session: td.session ?? null,
    notes: td.notes ?? "",
  };
  return { ...raw, training_day: { ...td, template } };
}

export function useTrainingWeek(getJson, anchorIso) {
  const [byDate, setByDate] = useState({});
  const [error, setError] = useState("");
  const [errorCode, setErrorCode] = useState(null);
  const [weeklyData, setWeeklyData] = useState({ monday: null, plans: null, actuals: null, error: "" });
  const cacheRef = useRef({});
  const dates = getWeekDates(anchorIso);
  const monday = dates[0];

  useEffect(() => {
    const missing = getWeekDates(monday).filter((d) => !cacheRef.current[d]);
    if (!missing.length) return;
    let alive = true;
    Promise.all(
      missing.map(async (d) => [
        d,
        normalizeTrainingDashboard(await getTrainingDashboard(getJson, d)),
      ])
    )
      .then((pairs) => {
        if (!alive) return;
        cacheRef.current = { ...cacheRef.current, ...Object.fromEntries(pairs) };
        setByDate(cacheRef.current);
        setError("");
        setErrorCode(null);
      })
      .catch((e) => {
        if (alive) {
          setError(String(e?.message || e));
          setErrorCode(e?.code ?? null);
        }
      });
    return () => { alive = false; };
  }, [getJson, monday]);

  useEffect(() => {
    let active = true;
    const sunday = getWeekDates(monday)[6];
    async function loadActuals() {
      const entries = [];
      let offset = 0;
      let more = true;
      while (more) {
        const page = await getJson(`/actuals?limit=100&offset=${offset}&from=${monday}&to=${sunday}`);
        if (!Array.isArray(page?.items) || !page.pagination) throw new Error("Ungültige Trainingsdaten");
        entries.push(...page.items);
        if (!page.pagination.hasMore) { more = false; continue; }
        if (!Number.isInteger(page.pagination.nextOffset) || page.pagination.nextOffset <= offset) {
          throw new Error("Ungültige Seitennummer der Trainingsdaten");
        }
        offset = page.pagination.nextOffset;
      }
      return entries;
    }
    async function load() {
      const [planResult, actualsResult] = await Promise.allSettled([
        getJson(`/daily-plans?from=${monday}&to=${sunday}`).then((result) => {
          if (!Array.isArray(result?.items) || !result.revisions || typeof result.revisions !== "object") {
            throw new Error("Ungültige Tagesplandaten");
          }
          return result;
        }),
        loadActuals(),
      ]);
      const failed = planResult.status === "rejected" || actualsResult.status === "rejected";
      const failure = planResult.status === "rejected" ? planResult.reason :
        actualsResult.status === "rejected" ? actualsResult.reason : null;
      const result = planResult.status === "fulfilled" && actualsResult.status === "fulfilled" ? planResult.value : null;
      if (active) setWeeklyData({
        monday,
        plans: result ? Object.fromEntries(result.items.map((plan) => [plan.date, plan])) : null,
        revisions: result?.revisions,
        actuals: actualsResult.status === "fulfilled" ? actualsResult.value : null,
        error: failed ? String(failure?.message || failure || "Unbekannter Fehler") : "",
        errorCode: failure?.code ?? null,
      });
    }
    load().catch((e) => {
      if (active) setWeeklyData({ monday, plans: null, actuals: null,
        error: String(e?.message || e), errorCode: e?.code ?? null });
    });
    return () => { active = false; };
  }, [getJson, monday]);

  const weekly = weeklyData.monday === monday ? weeklyData : { plans: null, actuals: null, error: "" };
  return {
    dates, byDate, error, errorCode, loading: !error && dates.some((d) => !byDate[d]),
    plans: weekly.plans, revisions: weekly.revisions, actuals: weekly.actuals,
    dailyError: weekly.error, dailyErrorCode: weekly.errorCode, dailyLoading: !weekly.error && !weekly.plans,
  };
}
