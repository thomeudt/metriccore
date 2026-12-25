// Datums- und Zahlenformate fuer die Anzeige. Datumsrechnung laeuft in UTC (12 Uhr).
export function isoDay(iso) {
  return new Date(`${iso}T12:00:00Z`);
}

export function toIso(d) {
  return d.toISOString().slice(0, 10);
}

export function addDaysIso(iso, deltaDays) {
  if (!iso) return iso;
  const d = isoDay(iso);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return toIso(d);
}

export function daysBetweenIso(aIso, bIso) {
  if (!aIso || !bIso) return null;
  return Math.round((isoDay(bIso) - isoDay(aIso)) / 86400000);
}

// Woche von Montag bis Sonntag
export function getWeekDates(anchorIso) {
  const dow = isoDay(anchorIso).getUTCDay();
  const monday = addDaysIso(anchorIso, dow === 0 ? -6 : 1 - dow);
  return Array.from({ length: 7 }, (_, i) => addDaysIso(monday, i));
}

function dateFormat(options) {
  const fmt = new Intl.DateTimeFormat("de-DE", { timeZone: "UTC", ...options });
  return (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso ?? "") ? fmt.format(isoDay(iso)) : String(iso ?? ""));
}

export const fmtWeekday = dateFormat({ weekday: "long" });
export const fmtWeekdayShort = dateFormat({ weekday: "short" });
export const fmtDayMonth = dateFormat({ day: "numeric", month: "long" });
export const fmtMonthYear = dateFormat({ month: "long", year: "numeric" });
export const fmtShortDate = dateFormat({ day: "2-digit", month: "2-digit" });

export function dayNumber(iso) {
  return Number(String(iso ?? "").slice(8, 10)) || "";
}

// null/undefined/"" bleiben leer, statt als 0 zu erscheinen
export function toNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function fmtNum(value, maxDigits = 1, minDigits = 0) {
  const n = toNumber(value);
  if (n === null) return "–";
  return new Intl.NumberFormat("de-DE", {
    maximumFractionDigits: maxDigits,
    minimumFractionDigits: minDigits,
  }).format(n).replace("-", "−");
}

export function fmtDuration(minutes) {
  const n = toNumber(minutes);
  if (n === null) return "–";
  const total = Math.round(n);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")} h`;
}

export function fmtRange(range, unit = "") {
  if (!Array.isArray(range) || range.length !== 2) return null;
  return `${fmtNum(range[0])}–${fmtNum(range[1])}${unit ? ` ${unit}` : ""}`;
}
