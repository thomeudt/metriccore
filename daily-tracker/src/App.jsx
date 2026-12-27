// src/App.jsx

import React, {
  useState,
  useRef,
  useEffect,
  useCallback,
} from "react";
import "./App.css";
import { blankActuals, initializeActualsFromPlan, mergePlanIntoEntry, sanitizeJsonQuotes, withDraftSections } from "./utils";
import { useAuth } from "./hooks/useAuth.jsx";
import { useApi } from "./hooks/useApi.js";
import { useViewHistory } from "./hooks/useViewHistory.js";
import { useDraft, validRevision } from "./hooks/useDraft.js";
import { useActualsHistory } from "./hooks/useActualsHistory.js";
import GoogleLoginButton from "./components/GoogleLoginButton.jsx";
import AppHeader from "./components/AppHeader.jsx";
import AppViewRouter from "./views/AppViewRouter.jsx";
import { todayIso } from "./helpers/todayIso.js";
import { validateTimelinePage } from "./helpers/sessionTimeline.js";
import { discardDayDrafts, listDayDraftKeys } from "./helpers/sessionDraftStorage.js";

function App() {
  const [view, setView] = useState("home"); // "home" | "plan" | "form" | "progress" | "admin" | "checkin"
  const [planJson, setPlanJson] = useState("");
  const [error, setError] = useState("");
  const [importMode, setImportMode] = useState("merge"); // "merge" | "replace"
  const [importPreviewCount, setImportPreviewCount] = useState(0);
  const [importItems, setImportItems] = useState([]);
  const importReadRef = useRef(0);
  const [sessionExpiringSoon, setSessionExpiringSoon] = useState(false);
  const refreshTimerRef = useRef(null);
  const [isSavedPlanLoading, setIsSavedPlanLoading] = useState(false);
  const [dayPlanTarget, setDayPlanTarget] = useState("today"); // "today" | "tomorrow"
  const [isEstimatingMacros, setIsEstimatingMacros] = useState(false);
  const [nutritionEstimateAvailable, setNutritionEstimateAvailable] = useState(false);
  const [checkinDate, setCheckinDate] = useState(todayIso());
  const [formFocus, setFormFocus] = useState("morning"); // "morning" | "gym" | "ride" | "food"
  const [formSessionId, setFormSessionId] = useState(null);
  const [planSessionId, setPlanSessionId] = useState(null);
  const [formFormat, setFormFormat] = useState("legacy");
  const [homeKey, setHomeKey] = useState(0);
  const [editorDate, setEditorDate] = useState(null);
  const [lastDailyPlanDate, setLastDailyPlanDate] = useState(null);
  const [homeDate, setHomeDate] = useState(null);
  const [editorDirty, setEditorDirty] = useState(false);
  const [editorBusy, setEditorBusy] = useState(false);
  const editorDirtyRef = useRef(false);
  const editorBusyRef = useRef(false);



  const {
    googleToken,
    googleUser,
    clientId,
    authHeaders,
    authLoading,
    oidcEnabled,
    googleEnabled,
    handleGoogleLogin,
    handleGoogleLink,
    handleOidcLogin,
    handleLogout,
  } = useAuth();

  const { withApi, getJson, postJson, putJson, patchJson, deleteJson } = useApi(authHeaders);
  useEffect(() => {
    if (!googleUser) {
      // Reset availability immediately when the user signs out.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setNutritionEstimateAvailable(false);
      return;
    }
    let active = true;
    getJson("/nutrition/estimate/config")
      .then((config) => { if (active) setNutritionEstimateAvailable(config.available === true); })
      .catch((error) => {
        if (active) setNutritionEstimateAvailable(false);
        console.warn("Could not check nutrition estimation availability:", error);
      });
    return () => { active = false; };
  }, [getJson, googleUser]);
  const draft = useDraft({ postJson, putJson, patchJson });
  const { data: dailyActuals, setData: setDailyActuals, id: editingId } = draft;

  const {
    items: historyItems,
    isLoading: historyLoading,
    hasMore: historyHasMore,
    error: historyError,
    loadInitial,
    loadMore,
    removeItem: removeHistoryItem,
  } = useActualsHistory({ getJson, pageSize: 20 });

  const setDailyPlanDirty = useCallback((value) => {
    editorDirtyRef.current = value;
    setEditorDirty(value);
  }, []);
  const setDailyPlanBusy = useCallback((value) => {
    editorBusyRef.current = value;
    setEditorBusy(value);
  }, []);

  const confirmPlanExit = () => {
    if (view !== "plan-editor" && view !== "sessions-v2" && !(view === "form" && formFormat === "session")) return true;
    if (editorBusyRef.current) {
      window.alert("Bitte warte, bis die Aktion abgeschlossen ist.");
      return false;
    }
    if (!editorDirtyRef.current) return true;
    if (!window.confirm("Der Tag enthält ungespeicherte Änderungen. Verwerfen?")) return false;
    if (view === "form" && formFormat === "session") {
      const { keys, error } = listDayDraftKeys(googleUser?.userId, editorDate);
      const warning = error || discardDayDrafts(keys);
      if (warning) {
        window.alert(warning);
        return false;
      }
    }
    return true;
  };

  useEffect(() => {
    if (!editorDirty && !editorBusy) return;
    const handler = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [editorDirty, editorBusy]);

  const goBack = useViewHistory(view, (previous) => {
    if (!confirmPlanExit()) return false;
    // Ein geschlossener Entwurf laesst sich nicht wieder aufrufen
    const target = (previous === "form" && (formFormat === "session" ? view !== "checkin" : !dailyActuals)) ||
      previous === "plan-editor" || previous === "sessions-v2" ? "home" : previous;
    if (target === "progress") loadInitial();
    setError("");
    setView(target);
  });

  const progressSectionRef = useRef(null);

  useEffect(() => {
    loadInitial();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const triggerReauth = useCallback(() => {
    setSessionExpiringSoon(true);

    try {
      if (window.google?.accounts?.id) {
        window.google.accounts.id.prompt();
      } else {
        console.warn("google.accounts.id nicht verfuegbar fuer Reauth.");
      }
    } catch (e) {
      console.warn("Konnte Reauth-Prompt nicht starten:", e);
    }
  }, []);

  // Token- und Allowlist-Check
  useEffect(() => {
    if (!googleToken || !googleUser) return;

    // 1) Lokales Exp-Check
    if (googleUser.exp && googleUser.exp * 1000 < Date.now()) {
      console.log("Google Token abgelaufen, Session wird zurueckgesetzt.");
      handleLogout();
      return;
    }

    // 2) Backend-Check: ist dieser Token + Email noch erlaubt?
    (async () => {
      try {
        const res = await fetch(withApi("/me"), {
          headers: authHeaders(),
          credentials: "include",
        });
        if (!res.ok) {
          console.log(
            "Backend-Session/Allowlist pruefung fehlgeschlagen:",
            res.status
          );
          // z.B. 401 (ungueltiges Token) oder 403 (nicht mehr erlaubt)
          handleLogout();
        }
      } catch (e) {
        console.warn("Konnte /me nicht pruefen:", e);
        // Entscheidung: hier nicht sofort ausloggen (Offline-Betrieb moeglich)
      }
    })();
  }, [googleToken, googleUser, withApi, authHeaders, handleLogout]);

  // Reauth-Timer
  useEffect(() => {
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }

    if (!googleToken || !googleUser?.exp) {
      // Clear the previous user's expiry warning when authentication ends.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSessionExpiringSoon(false);
      return;
    }

    const expiresAt = googleUser.exp * 1000; // Sekunden -> ms
    const now = Date.now();

    const REFRESH_BEFORE_MS = 5 * 60 * 1000;
    const fireAt = expiresAt - REFRESH_BEFORE_MS;

    if (fireAt <= now) {
      triggerReauth();
      return;
    }

    const delay = fireAt - now;
    refreshTimerRef.current = setTimeout(() => {
      triggerReauth();
    }, delay);

    return () => {
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
      }
    };
  }, [googleToken, googleUser?.exp, triggerReauth]);




  // Datum fuer DayPlan bestimmen (heute oder morgen)
  function computeDayPlanDate(targetMode = dayPlanTarget) {
    const baseIso = dailyActuals?.date || todayIso();

    if (targetMode === "today") {
      return baseIso;
    }

    const [year, month, day] = baseIso.split("-").map(Number);
    const baseUtc = new Date(Date.UTC(year, month - 1, day));

    if (targetMode === "tomorrow") {
      baseUtc.setUTCDate(baseUtc.getUTCDate() + 1);
    }

    const y = baseUtc.getUTCFullYear();
    const m = String(baseUtc.getUTCMonth() + 1).padStart(2, "0");
    const d = String(baseUtc.getUTCDate()).padStart(2, "0");

    return `${y}-${m}-${d}`;
  }

  // Offene Eingaben sichern. Klappt das nicht, entscheidet die Rueckfrage.
  async function finishDraft() {
    await draft.settle();
    if (!draft.isDirty()) return true;
    try {
      await draft.save();
      return true;
    } catch {
      return window.confirm(`Die Eingaben für ${dailyActuals.date} konnten nicht gespeichert werden. Verwerfen?`);
    }
  }

  function openDraft(data, id = null, focus = "morning", revision = null, setOperations = []) {
    draft.open(data, id, revision, setOperations);
    setFormFormat("legacy");
    setFormFocus(["morning", "gym", "ride", "food"].includes(focus) ? focus : "morning");
    navigate("form");
  }

  function navigate(nextView) {
    setError("");
    setView(nextView);
    window.scrollTo({ top: 0 });
  }

  async function usesSessionV2ForNewDay(date) {
    const policy = await getJson("/session-policy");
    const cutoff = policy?.cutover_date;
    if (!["v1", "v2"].includes(policy?.default_format) ||
        (cutoff !== null && (typeof cutoff !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(cutoff) || !Number.isFinite(Date.parse(cutoff)) ||
        new Date(cutoff).toISOString().slice(0, 10) !== cutoff))) {
      throw new Error("Ungültige Stichtagskonfiguration.");
    }
    return policy.default_format === "v2" || (cutoff !== null && date >= cutoff);
  }

  // Einen Tag oeffnen: vorhandener Eintrag und Plan werden zusammengefuehrt, sonst leer beginnen.
  // givenPlan ersetzt den gespeicherten Tagesplan (Import von Hand).
  async function openDay(date, focus, givenPlan = null) {
    try {
      const [planResult, actualsResult] = await Promise.allSettled([
        givenPlan ?? getJson(`/daily-plans/${encodeURIComponent(date)}`).then((res) => res.plan),
        getJson(`/actuals?from=${encodeURIComponent(date)}&to=${encodeURIComponent(date)}&limit=2&offset=0`),
      ]);
      if (actualsResult.status === "rejected") throw actualsResult.reason;
      const actuals = actualsResult.value;
      const items = actuals?.items;
      if (!Array.isArray(items)) throw new Error("Backend hat kein items-Array geliefert.");
      if (actuals.actuals_write_version !== 2) {
        alert("Das Backend unterstützt noch keine sichere Speicherung. Bitte aktualisiere MetricCore.");
        return;
      }
      if (!Number.isSafeInteger(actuals.pagination?.total)) throw new Error("Backend liefert keine Gesamtzahl.");
      if (actuals.pagination.total > 1) {
        alert("Für diesen Tag gibt es mehrere Einträge. Bitte bearbeite den gewünschten Eintrag einzeln im Verlauf.");
        return;
      }
      const entry = items[0];
      if (items.length !== actuals.pagination.total || (entry && entry.date !== date)) {
        throw new Error("Widerspruechliche Tagesdaten.");
      }
      if (!entry && await usesSessionV2ForNewDay(date)) {
        setEditorDate(date);
        setHomeDate(date);
        setFormFormat("session");
        setFormFocus(focus);
        navigate("form");
        return;
      }
      if (planResult.status === "rejected") {
        if (givenPlan || planResult.reason?.code !== "SESSION_V2_UPGRADE_REQUIRED" || !entry) {
          throw planResult.reason;
        }
        alert("Der vorhandene Eintrag wird ohne Übernahme des v2-Tagesplans geöffnet.");
      }
      const plan = planResult.status === "fulfilled" ? planResult.value : null;

      if (plan?.version === "DAY_PLAN v1" && plan.date === date) {
        startFromPlan(plan, entry, focus);
      } else if (entry) {
        openDraft(withDraftSections({ ...entry.data, date: entry.data.date ?? entry.date }), entry.id, focus, entry.revision);
      } else {
        openDraft(blankActuals(date), null, focus);
      }
    } catch (e) {
      if (e?.code === "SESSION_V2_UPGRADE_REQUIRED" && !givenPlan) {
        setEditorDate(date);
        setHomeDate(date);
        setFormFormat("session");
        setFormFocus(focus);
        navigate("form");
        return;
      }
      console.error("Tag konnte nicht geoeffnet werden:", e);
      alert("Der Tag konnte nicht geladen werden. Prüfe die Verbindung und versuche es noch einmal.");
    }
  }

  const handleStartEntry = async (dateIso, focus = "morning", sessionId = null) => {
    if (!confirmPlanExit()) return;
    const date = dateIso || todayIso();
    if (await finishDraft()) {
      setFormSessionId(sessionId);
      if (sessionId) {
        setEditorDate(date);
        setHomeDate(date);
        setFormFormat("session");
        setFormFocus(focus);
        navigate("form");
        return;
      }
      await openDay(date, focus);
    }
  };

  const handleNavigate = (nextView) => {
    if (nextView === "form" && view === "form" && formFormat === "session") return;
    if (!confirmPlanExit()) return;
    if (nextView === "form") {
      // Offene Eingaben fortsetzen, sonst den heutigen Tag frisch laden
      if (draft.isDirty()) navigate("form");
      else handleStartEntry(todayIso(), dailyActuals?.date === todayIso() ? formFocus : "morning");
    } else if (nextView === "progress") {
      handleShowProgress();
    } else {
      // Erneut auf "Heute" tippen fuehrt zum heutigen Tag zurueck
      if (nextView === "home") {
        setHomeDate(null);
        setHomeKey((k) => k + 1);
      }
      navigate(nextView);
    }
  };

  const refreshProgress = async () => {
    await loadInitial();
    setView("progress");

    requestAnimationFrame(() => {
      if (progressSectionRef.current) {
        progressSectionRef.current.scrollIntoView({
          behavior: "smooth",
          block: "start",
        });
      } else {
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    });
  };

  const handleShowProgress = async () => {
    try {
      await refreshProgress();
      setView("progress");
    } catch (error) {
      console.error("Fehler beim Laden der Fortschrittsdaten:", error);
      alert("Laden der Daten fehlgeschlagen. Laeuft das Backend?");
    }
  };

  // Helper: Datei einlesen (Backup)
  function handleBackupFileChange(e) {
    const file = e.target.files?.[0];
    const readId = ++importReadRef.current;
    setImportItems([]);
    setImportPreviewCount(0);
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => {
      if (readId !== importReadRef.current) return;
      alert("Backup-Datei konnte nicht gelesen werden.");
    };
    reader.onload = () => {
      if (readId !== importReadRef.current) return;
      try {
        const json = JSON.parse(reader.result);
        const arr = Array.isArray(json) ? json : json?.items;
        if (!Array.isArray(arr) || arr.length === 0) throw new Error("Keine Einträge.");
        const normalized = arr.map((item) => {
          if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Ungültiger Eintrag.");
          const wrapped = Object.hasOwn(item, "data");
          const data = wrapped ? item.data : item;
          if (!data || typeof data !== "object" || Array.isArray(data) ||
              typeof (data.date ?? item.date) !== "string" || !(data.date ?? item.date)) {
            throw new Error("Ungültiger Eintrag.");
          }
          return wrapped ? item : { data: item };
        });
        setImportItems(normalized);
        setImportPreviewCount(normalized.length);
      } catch {
        alert("Ungültige Backup-Datei: Jeder Eintrag benötigt Daten und ein Datum.");
        setImportItems([]);
        setImportPreviewCount(0);
      }
    };
    reader.readAsText(file);
  }

  // Makro-Schaetzung via LLM
  const handleEstimateMacros = async () => {
    if (!dailyActuals) return;
    setIsEstimatingMacros(true);
    setError("");

    try {
      // Variante 1: nur schaetzen (kein DB write)
      const out = await postJson("/nutrition/estimate", { nutrition: dailyActuals.nutrition });
      const est = out?.estimate;
      if (!est) throw new Error("Keine estimate Daten erhalten.");

      setDailyActuals((prev) => ({
        ...prev,
        nutrition: {
          ...(prev.nutrition || {}),
          totals_P_g: est.totals_P_g,
          totals_C_g: est.totals_C_g,
          totals_F_g: est.totals_F_g,
          totals_kcal: est.totals_kcal,
          estimate_source: est.estimate_source,
          estimate_at: est.estimate_at,
          estimate_confidence_0_1: est.estimate_confidence_0_1,
          estimate_notes: est.estimate_notes
        }
      }));
    } catch (e) {
      console.error(e);
      setError("Makro-Schaetzung fehlgeschlagen.");
    } finally {
      setIsEstimatingMacros(false);
    }
  };

  // Import-Request
  async function handleImportSubmit() {
    if (importItems.length === 0) {
      alert("Bitte zuerst ein gueltiges Backup JSON waehlen.");
      return;
    }
    const readId = importReadRef.current;
    try {
      const preview = await postJson("/actuals/import", {
        mode: importMode, items: importItems, preview: true,
      });
      if (readId !== importReadRef.current) throw new Error("Die Backup-Datei wurde geändert. Bitte erneut starten.");
      if (!Array.isArray(preview?.expected) || preview.expected.some((entry) =>
        !Number.isSafeInteger(entry?.id) || typeof entry.date !== "string" || !validRevision(entry.revision))) {
        throw new Error("Ungültige Importvorschau.");
      }
      const action = importMode === "replace"
        ? `Replace löscht ${preview.expected.length} vorhandene Einträge und importiert ${importItems.length} Einträge.`
        : `Merge ersetzt bis zu ${preview.expected.length} vorhandene Einträge und importiert ${importItems.length} Einträge.`;
      if (!window.confirm(`${action} Fortfahren?`)) return;
      const out = await postJson("/actuals/import", {
        mode: importMode,
        items: importItems,
        expected: preview.expected,
      });
      alert(`${out.message}\nNeu: ${out.inserted} • Ersetzt: ${out.updated}`);

      await refreshProgress();
      setImportItems([]);
      setImportPreviewCount(0);
      setView("progress");
    } catch (e) {
      console.error(e);
      alert(`Import fehlgeschlagen: ${e.message}`);
    }
  }

  const handleDeleteEntry = async (entry) => {
    const ok = window.confirm(
      `Trainingstag vom ${entry.data.date} wirklich löschen?`
    );
    if (!ok) return;

    try {
      if (!validRevision(entry.revision)) {
        alert("Der Eintrag kann ohne gültigen Versionsstand nicht sicher gelöscht werden. Bitte lade den Verlauf erneut.");
        return;
      }
      const out = await deleteJson(`/actuals/${entry.id}`, { "If-Match": `"${entry.revision}"` });
      alert(out.message);

      if (editingId === entry.id) {
        draft.close();
        setPlanJson("");
      }

      removeHistoryItem(entry.id);

      setView("progress");
    } catch (e) {
      console.error(e);
      alert(e?.status === 409
        ? "Der Eintrag wurde zwischenzeitlich geändert und nicht gelöscht. Bitte lade den Verlauf erneut."
        : "Loeschen fehlgeschlagen. Bitte Konsole pruefen.");
    }
  };

  const handleStartFromSavedPlan = async (plan, entry, selected = false) => {
    if (!(await finishDraft())) return;
    if (!selected) return openDay(plan.date, undefined, plan);
    try {
      startFromPlan(plan, entry);
    } catch (error) {
      console.error("Eintrag konnte nicht geoeffnet werden:", error);
      alert("Der Eintrag konnte nicht sicher geladen werden. Bitte aktualisiere das Backend.");
    }
  };

  const startFromPlan = (plan, entry, focus) => {
    const day = initializeActualsFromPlan(plan);
    delete day.sleep_h;
    delete day.morning_weight_kg;
    day.gym.done = false;
    day.gym.sets = day.gym.sets.map((set) => ({ ...set, reps: "", load: "", RIR: "" }));
    day.ride = { ...day.ride, done: false, type: plan.ride?.type || "", duration_min: 0, RPE: 0 };

    const previous = entry ? { ...entry.data, date: entry.data.date ?? entry.date } : null;
    if (previous) {
      const merged = mergePlanIntoEntry(day, previous);
      const operations = Array.isArray(previous.gym?.sets) && previous.gym.sets.length > 0
        ? [] : merged.gym.sets.map((set, index) => ({ op: "insert", index, set }));
      openDraft(merged, entry.id, focus, entry.revision, operations);
    } else {
      openDraft(day, null, focus ?? (plan.gym?.planned ? "gym" : plan.ride?.planned ? "ride" : "morning"));
    }
  };

  const handleLoadPlan = async () => {
    try {
      setError("");
      const raw = sanitizeJsonQuotes(planJson);
      const plan = JSON.parse(raw);

      if (plan.version !== "DAY_PLAN v1") {
        throw new Error("Invalid or unsupported DAY_PLAN version.");
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(plan.date ?? "")) throw new Error("Im Plan fehlt ein gültiges Datum.");
      if (await finishDraft()) await openDay(plan.date, plan.gym?.planned || !plan.ride?.planned ? "gym" : "ride", plan);
    } catch (e) {
      setError(
        "Fehler beim Parsen des JSON. Bitte ueberpruefe das Format. Details: " +
        e.message
      );
    }
  };

  async function handleFetchSavedDayPlan() {
    if (isSavedPlanLoading) return;

    setIsSavedPlanLoading(true);
    setError("");
    try {
      const targetDate = computeDayPlanDate(dayPlanTarget);
      const { plan } = await getJson(`/daily-plans/${encodeURIComponent(targetDate)}`);
      if (plan === null) {
        setError(`Für ${targetDate} gibt es keinen gespeicherten Tagesplan.`);
        return;
      }
      if (plan?.version !== "DAY_PLAN v1" || plan.date !== targetDate) {
        setError("MetricCore hat einen ungültigen Tagesplan zurückgegeben.");
        return;
      }
      setPlanJson(JSON.stringify(plan, null, 2));
    } catch {
      setError("Der gespeicherte Tagesplan konnte nicht geladen werden.");
    } finally {
      setIsSavedPlanLoading(false);
    }
  }

  const handleActualsChange = (section, field, value, index = null) => {
    if (section === "gym" && field === "sets" && index !== null) {
      value = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, item === undefined ? null : item]));
      draft.recordSetOperation({ op: "update", index, changes: value });
    }
    setDailyActuals((prevActuals) => {
      const newActuals = { ...prevActuals };
      if (index !== null) {
        newActuals[section][field][index] = {
          ...newActuals[section][field][index],
          ...value,
        };
      } else if (typeof newActuals[section][field] === "object") {
        newActuals[section][field] = {
          ...newActuals[section][field],
          ...value,
        };
      } else {
        newActuals[section][field] = value;
      }
      return newActuals;
    });
  };

  const handleNestedChange = (path, value, setOperation) => {
    if (setOperation) draft.recordSetOperation(setOperation);
    setDailyActuals((prev) => {
      const newState = JSON.parse(JSON.stringify(prev)); // Deep copy
      let current = newState;
      for (let i = 0; i < path.length - 1; i++) {
        current[path[i]] ??= {};
        current = current[path[i]];
      }
      current[path[path.length - 1]] = value;
      return newState;
    });
  };

  const downloadJson = (filename, data) => {
    const jsonString = JSON.stringify(data, null, 2);
    const blob = new Blob([jsonString], { type: "application/json" });
    const url = URL.createObjectURL(blob);

    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();

    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleDownloadJson = async () => {
    try {
      const items = [];
      const ids = new Set();
      let total;
      let offset = 0;
      while (offset !== null) {
        const page = await getJson(`/actuals?limit=100&offset=${offset}`);
        const pagination = page?.pagination;
        if (!Array.isArray(page?.items) || !Number.isSafeInteger(pagination?.total)) {
          throw new Error("Unvollständige Antwort für den Export.");
        }
        total ??= pagination.total;
        const end = offset + page.items.length;
        const hasMore = end < total;
        if (
          pagination.total !== total || pagination.offset !== offset || end > total ||
          pagination.hasMore !== hasMore ||
          pagination.nextOffset !== (hasMore ? end : null) ||
          (hasMore && page.items.length === 0)
        ) {
          throw new Error("Die Exportseiten stimmen nicht überein.");
        }
        for (const item of page.items) {
          if (ids.has(item.id)) throw new Error("Ein Eintrag wurde mehrfach geliefert.");
          ids.add(item.id);
          items.push(item);
        }
        offset = pagination.nextOffset;
      }

      if (items.length === 0) {
        alert("Keine Daten zum Herunterladen vorhanden.");
        return;
      }

      const currentDate = new Date().toISOString().split("T")[0];
      downloadJson(`workout_backup_${currentDate}.json`, {
        items,
        pagination: {
          limit: items.length,
          offset: 0,
          total: items.length,
          hasMore: false,
          nextOffset: null,
        },
      });
    } catch (error) {
      console.error("Fehler beim Herunterladen der Daten:", error);
      alert("Das Backup konnte nicht vollständig geladen werden. Bitte versuche es erneut.");
    }
  };

  const handleDownloadSessionData = async () => {
    try {
      const data = await getJson("/v2/sessions/export");
      if (data?.version !== "SESSION_DATA_EXPORT v1" ||
          typeof data.exported_at !== "string" || !Number.isFinite(Date.parse(data.exported_at)) ||
          !Array.isArray(data.limitations) || !data.limitations.every((item) => typeof item === "string")) {
        throw new Error("Ungültige Exportantwort.");
      }
      for (const [kind, items] of [["plan", data.plans], ["actual", data.actuals]]) {
        if (!Array.isArray(items)) throw new Error("Unvollständige Exportantwort.");
        validateTimelinePage({ kind, items, pagination: {
          limit: items.length, offset: 0, total: items.length, hasMore: false, nextOffset: null,
        } }, kind, 0, items.length);
      }
      downloadJson(`metriccore_sitzungsdaten_${todayIso()}.json`, data);
    } catch (error) {
      console.error("Sitzungsdaten konnten nicht exportiert werden:", error);
      alert("Sitzungsdaten konnten nicht vollständig exportiert werden.");
    }
  };

  const handleDownloadLatestJson = async () => {
    try {

      const allData = await getJson("/actuals");
      const data = allData.items;

      if (!Array.isArray(data) || data.length === 0) {
        alert("Keine Daten zum Herunterladen vorhanden.");
        return;
      }

      const latest = data.reduce((acc, curr) => {
        if (!acc) return curr;

        const accDate = acc?.data?.date || acc?.date;
        const currDate = curr?.data?.date || curr?.date;

        if (!currDate) return acc;
        if (!accDate) return curr;

        return currDate > accDate ? curr : acc;
      }, null);

      if (!latest) {
        alert("Konnte keinen gueltigen Eintrag mit Datum finden.");
        return;
      }

      const latestDate = latest?.data?.date || latest?.date || "unknown";
      downloadJson(`workout_latest_${latestDate}.json`, latest);
    } catch (error) {
      console.error("Fehler beim Herunterladen des neuesten Eintrags:", error);
      alert(
        "Download fehlgeschlagen. Bitte stelle sicher, dass das Backend laeuft."
      );
    }
  };

  const handleEditEntry = async (entryToEdit, focus = "morning") => {
    if (!(await finishDraft())) return;
    try {
      openDraft(withDraftSections({ ...entryToEdit.data, date: entryToEdit.data.date ?? entryToEdit.date }), entryToEdit.id, focus, entryToEdit.revision);
    } catch (error) {
      console.error("Eintrag konnte nicht geoeffnet werden:", error);
      alert("Der Eintrag konnte nicht sicher geladen werden. Bitte aktualisiere das Backend.");
    }
  };

  const handleCloseForm = async () => {
    if (formFormat === "session") {
      goBack();
      return;
    }
    if (!(await finishDraft())) return;
    draft.close();
    setPlanJson("");
    goBack();
  };

  const handleOpenCheckin = useCallback((iso) => {
    setCheckinDate(iso || todayIso());
    setView("checkin");
    window.scrollTo({ top: 0 });
  }, []);

  if (authLoading) {
    return <div className="login"><main><h1>MetricCore</h1><p>Checking your session…</p></main></div>;
  }

  if (!googleUser || (!googleToken && googleUser.authMethod !== "oidc_browser")) {
    return (
      <div className="login">
        <main>
          <svg className="login-mark" viewBox="0 0 230 190" aria-hidden="true">
            <rect className="shape-gym is-done" x="10" y="50" width="124" height="124" />
            <circle className="shape-ride is-done" cx="146" cy="78" r="70" />
          </svg>
          <h1>MetricCore</h1>
          <p>Sign in to view your training data.</p>
          {oidcEnabled ? <button className="primary wide" type="button" onClick={handleOidcLogin}>Sign in</button> : null}
          {googleEnabled ? <GoogleLoginButton clientId={clientId} onLogin={handleGoogleLogin} /> : null}
          {!oidcEnabled && !googleEnabled ? <p className="notice is-error">No login provider is configured.</p> : null}
        </main>
      </div>
    );
  }

  return (
    <div className={`App is-${view}`}>
      <AppHeader view={view} user={googleUser} onNavigate={handleNavigate}
        onLogout={() => { if (confirmPlanExit()) handleLogout(); }} />

      {sessionExpiringSoon && (
        <p className="notice" role="status">
          Deine Anmeldung läuft bald ab. Melde dich neu an, bevor du speicherst.
        </p>
      )}

      <main>
        <AppViewRouter
          view={view}

          // Admin
          planJson={planJson}
          error={error}
          onPlanJsonChange={setPlanJson}
          onLoadPlan={handleLoadPlan}
          onFetchSavedDayPlan={handleFetchSavedDayPlan}
          isSavedPlanLoading={isSavedPlanLoading}
          dayPlanTarget={dayPlanTarget}
          dayPlanDate={computeDayPlanDate(dayPlanTarget)}
          onDayPlanTargetChange={setDayPlanTarget}
          importPreviewCount={importPreviewCount}
          importMode={importMode}
          onImportModeChange={setImportMode}
          onBackupFileChange={handleBackupFileChange}
          onImportSubmit={handleImportSubmit}
          onDownloadJson={handleDownloadJson}
          onDownloadLatestJson={handleDownloadLatestJson}
          onDownloadSessionData={handleDownloadSessionData}

          // Form
          dailyActuals={dailyActuals}
          onNestedChange={handleNestedChange}
          onActualsChange={handleActualsChange}
          onCloseForm={handleCloseForm}
          onEstimateMacros={handleEstimateMacros}
          nutritionEstimateAvailable={nutritionEstimateAvailable}
          isEstimatingMacros={isEstimatingMacros}
          formFocus={formFocus}
          formSessionId={formSessionId}
          formFormat={formFormat}
          onFormFocusChange={setFormFocus}
          onStartEntry={handleStartEntry}
          saveState={draft.saveState}
          saveError={draft.saveError}
          onSetSaved={draft.requestSave}


          // Progress
          historyItems={historyItems}
          historyLoading={historyLoading}
          historyError={historyError}
          historyHasMore={historyHasMore}
          onLoadMore={loadMore}
          onEditEntry={handleEditEntry}
          onStartFromSavedPlan={handleStartFromSavedPlan}
          onDeleteEntry={handleDeleteEntry}

          // Training
          withApi={withApi}
          authHeaders={authHeaders}

          // Home
          getJson={getJson}
          postJson={postJson}
          putJson={putJson}
          deleteJson={deleteJson}
          user={googleUser}
          googleEnabled={googleEnabled}
          googleClientId={clientId}
          onLinkGoogle={handleGoogleLink}

          // Check-in navigation
          checkinDate={checkinDate}
          onOpenCheckin={(date) => { if (confirmPlanExit()) handleOpenCheckin(date); }}
          onCloseCheckin={goBack}
          onOpenPlan={() => navigate("plan")}
          homeKey={homeKey}
          editorDate={editorDate}
          planSessionId={planSessionId}
          lastDailyPlanDate={lastDailyPlanDate}
          homeDate={homeDate}
          onOpenDailyPlan={async (date, selection) => {
            if (!(await finishDraft())) return;
            setPlanSessionId(selection?.sessionId || null);
            if (selection?.source === "v2" || selection?.source === "legacy") {
              setEditorDate(date);
              setHomeDate(date);
              navigate(selection.source === "v2" ? "sessions-v2" : "plan-editor");
              return;
            }
            try {
              const { plan } = await getJson(`/daily-plans/${encodeURIComponent(date)}`);
              setEditorDate(date);
              setHomeDate(date);
              navigate(!plan && await usesSessionV2ForNewDay(date) ? "sessions-v2" : "plan-editor");
            } catch (error) {
              if (error?.code === "SESSION_V2_UPGRADE_REQUIRED") {
                setEditorDate(date);
                setHomeDate(date);
                navigate("sessions-v2");
              } else {
                console.error("Tagesplan konnte nicht geöffnet werden:", error);
                alert("Der Tagesplan konnte nicht geladen werden. Prüfe die Verbindung und versuche es noch einmal.");
              }
            }
          }}
          onOpenSessionV2={async (date) => {
            if (!(await finishDraft())) return;
            setPlanSessionId(null);
            setEditorDate(date);
            navigate("sessions-v2");
          }}
          onOpenHistory={handleShowProgress}
          onCloseDailyPlan={(completed) => { if (completed) setDailyPlanDirty(false); goBack(); }}
          onDailyPlanDirtyChange={setDailyPlanDirty}
          onDailyPlanBusyChange={setDailyPlanBusy}
          onDailyPlanChanged={(date) => {
            setLastDailyPlanDate(date);
            setHomeDate(date);
            setHomeKey((key) => key + 1);
          }}

        />
      </main>

    </div>
  );
}


export default App;
