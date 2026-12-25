// Haelt die Ansicht im Browserverlauf, damit die Zurueck-Geste innerhalb der App bleibt
import { useCallback, useEffect, useRef } from "react";

export function useViewHistory(view, onBack) {
  const onBackRef = useRef(onBack);
  const viewRef = useRef(view);
  useEffect(() => { onBackRef.current = onBack; });
  useEffect(() => { viewRef.current = view; }, [view]);

  useEffect(() => {
    const state = window.history.state;
    if (state?.view === view) return;
    const isFirst = state?.view === undefined;
    window.history[isFirst ? "replaceState" : "pushState"]({ view, depth: isFirst ? 0 : state.depth + 1 }, "");
  }, [view]);

  useEffect(() => {
    const handler = (e) => {
      if (e.state?.view === viewRef.current) return;
      if (onBackRef.current(e.state?.view ?? "home") === false) {
        window.history.pushState({ view: viewRef.current, depth: (e.state?.depth ?? 0) + 1 }, "");
      }

    };
    window.addEventListener("popstate", handler);
    return () => window.removeEventListener("popstate", handler);
  }, []);

  // Eine Ebene zurueck; ohne Vorgaenger zur Startansicht
  return useCallback(() => {
    if (window.history.state?.depth > 0) window.history.back();
    else onBackRef.current("home");
  }, []);
}

export function openHistoryOverlay(name, overlayData) {
  const state = window.history.state ?? {};
  window.history.pushState({ ...state, overlay: name, overlayData, depth: (state.depth ?? 0) + 1 }, "");
}

export function closeHistoryOverlay(name) {
  if (window.history.state?.overlay === name) window.history.back();
}
