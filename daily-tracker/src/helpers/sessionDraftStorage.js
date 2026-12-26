function keyFor(owner, date, sessionId) {
  if (owner == null || owner === "") throw new Error("Benutzerkennung fehlt");
  return `metriccore:v2-draft:${encodeURIComponent(String(owner))}:${date}:${sessionId == null ? "day" : `session:${encodeURIComponent(sessionId)}`}`;
}

export function readSessionDraft(owner, date, sessionId) {
  let raw = null;
  try {
    raw = sessionStorage.getItem(keyFor(owner, date, sessionId));
    return { value: raw === null ? null : JSON.parse(raw), error: "" };
  } catch (error) {
    console.warn("Lokaler Trainingsentwurf konnte nicht gelesen werden:", error);
    return { value: null, raw, error: "Lokaler Trainingsentwurf konnte nicht gelesen werden." };
  }
}

export function writeSessionDraft(owner, date, sessionId, value) {
  try {
    const key = keyFor(owner, date, sessionId);
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
    return "";
  } catch (error) {
    console.warn("Lokaler Trainingsentwurf konnte nicht gespeichert werden:", error);
    return "Lokaler Trainingsentwurf konnte nicht gespeichert werden; beim Neuladen können Eingaben verloren gehen.";
  }
}

export function listDayDraftKeys(owner, date) {
  try {
    const day = keyFor(owner, date);
    const prefix = keyFor(owner, date, "");
    const keys = [];
    for (let index = 0; index < sessionStorage.length; index++) {
      const key = sessionStorage.key(index);
      if (key === day || key?.startsWith(prefix)) keys.push(key);
    }
    return { keys, error: "" };
  } catch (error) {
    console.warn("Lokale Trainingsentwürfe konnten nicht ermittelt werden:", error);
    return { keys: [], error: "Lokale Trainingsentwürfe konnten nicht ermittelt werden." };
  }
}

export function discardDayDrafts(keys) {
  try {
    for (const key of keys) sessionStorage.removeItem(key);
    return "";
  } catch (error) {
    console.warn("Lokale Trainingsentwürfe konnten nicht verworfen werden:", error);
    return "Lokale Trainingsentwürfe konnten nicht vollständig verworfen werden.";
  }
}
