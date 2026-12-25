import { useEffect } from "react";

export function useScreenWakeLock(active) {
  useEffect(() => {
    if (!active || document.hidden || !navigator.wakeLock?.request) return undefined;
    let cancelled = false;
    let sentinel;
    const release = (lock) => {
      lock.release().catch((error) => console.warn("Display-Sperre konnte nicht freigegeben werden:", error));
    };
    navigator.wakeLock.request("screen").then((lock) => {
      if (cancelled) release(lock);
      else sentinel = lock;
    }).catch((error) => console.warn("Display-Sperre nicht verfügbar:", error));
    return () => {
      cancelled = true;
      if (sentinel) release(sentinel);
    };
  }, [active]);
}
