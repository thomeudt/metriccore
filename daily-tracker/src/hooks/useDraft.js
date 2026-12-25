// Entwurf eines Trainingstags mit Speicher-Warteschlange.
// Speichervorgaenge laufen strikt nacheinander: Das Backend legt bei jedem POST eine neue
// Zeile an, zwei parallele Anfragen wuerden denselben Tag also doppelt anlegen.
import { useCallback, useEffect, useRef, useState } from "react";

const AUTOSAVE_DELAY = 1200;

export function useDraft({ postJson, putJson }) {
  const [data, setData] = useState(null);
  const [id, setId] = useState(null);
  const [saveState, setSaveState] = useState(null); // null | "saving" | "saved" | "error"
  const [saveRequests, setSaveRequests] = useState(0);
  const sessionRef = useRef(null); // { data, id, base, chain }

  useEffect(() => {
    if (sessionRef.current && data) sessionRef.current.data = data;
  }, [data]);

  const open = useCallback((nextData, nextId = null) => {
    sessionRef.current = { data: nextData, id: nextId, base: JSON.stringify(nextData), chain: Promise.resolve() };
    setData(nextData);
    setId(nextId);
    setSaveState(null);
  }, []);

  const close = useCallback(() => {
    sessionRef.current = null;
    setData(null);
    setId(null);
    setSaveState(null);
  }, []);

  const isDirty = useCallback(() => {
    const s = sessionRef.current;
    return !!s && JSON.stringify(s.data) !== s.base;
  }, []);

  // Wartet laufende Speichervorgaenge ab, ohne einen neuen zu starten
  const settle = useCallback(() => sessionRef.current?.chain.catch(() => {}) ?? Promise.resolve(), []);

  const save = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return Promise.resolve();
    const isCurrent = () => sessionRef.current === session;

    session.chain = session.chain.catch(() => {}).then(async () => {
      const json = JSON.stringify(session.data);
      if (session.id && json === session.base) return;
      if (isCurrent()) setSaveState("saving");
      try {
        if (session.id) {
          await putJson(`/actuals/${session.id}`, session.data);
        } else {
          const result = await postJson("/actuals", session.data);
          if (!result?.id) throw new Error("Backend hat keine id geliefert.");
          session.id = result.id;
          if (isCurrent()) setId(result.id);
        }
        session.base = json;
        if (isCurrent()) setSaveState("saved");
      } catch (e) {
        if (isCurrent()) setSaveState("error");
        throw e;
      }
    });
    return session.chain;
  }, [postJson, putJson]);

  // Speichert, sobald die gerade ausgeloesten Aenderungen im Entwurf angekommen sind
  const requestSave = useCallback(() => setSaveRequests((n) => n + 1), []);
  const saveRef = useRef(save);
  useEffect(() => { saveRef.current = save; }, [save]);
  useEffect(() => {
    if (saveRequests && isDirty()) saveRef.current().catch((e) => console.error("Automatisches Speichern fehlgeschlagen:", e));
  }, [saveRequests, isDirty]);

  // Nach kurzer Eingabepause speichern, beim Wechsel in eine andere App sofort
  useEffect(() => {
    if (!isDirty()) return;
    const timer = setTimeout(requestSave, AUTOSAVE_DELAY);
    return () => clearTimeout(timer);
  }, [data, isDirty, requestSave]);
  useEffect(() => {
    const flush = () => { if (document.visibilityState === "hidden") requestSave(); };
    document.addEventListener("visibilitychange", flush);
    return () => document.removeEventListener("visibilitychange", flush);
  }, [requestSave]);

  // Nach einem Funkloch erneut versuchen, vor dem Schliessen mit offenen Eingaben warnen
  useEffect(() => {
    if (saveState !== "error") return;
    window.addEventListener("online", requestSave);
    return () => window.removeEventListener("online", requestSave);
  }, [saveState, requestSave]);
  useEffect(() => {
    const warn = (e) => { if (isDirty()) e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [isDirty]);

  return { data, setData, id, saveState, open, close, isDirty, settle, save, requestSave };
}
