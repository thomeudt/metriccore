const DEFAULT_TEMPO = "2010";

export function parseTempo(value) {
  const input = typeof value === "string" ? value.trim().toUpperCase() : "";
  const match = /^(?:TEMPO\b\s*[:.]?\s*)?((?:[0-9]{1,2}|X)(?:\s*[-–/:.]\s*|\s+)(?:[0-9]{1,2}|X)(?:(?:\s*[-–/:.]\s*|\s+)(?:[0-9]{1,2}|X)){1,2}|[0-9X]{3,4})(?=$|[\s,;().:–/-])/u.exec(input);
  const suffix = match ? input.slice(match[0].length) : "";
  const unambiguous = match && !/\d|(?<![A-Z])X(?![A-Z])/u.test(suffix);
  const parts = unambiguous ? match[1].split(/\s*[-–/:.]\s*|\s+/u) : [];
  if (parts.length === 1) parts.splice(0, 1, ...parts[0]);
  if (parts.length === 3) parts.push("0");
  const durations = parts.map((part) => part === "X" ? 1 : Number(part));
  const fallback = parts.length !== 4 || durations[0] === 0 || durations[2] === 0;
  const selected = fallback ? [...DEFAULT_TEMPO] : parts;
  const label = selected.every((part) => part.length === 1) ? selected.join("") : selected.join("-");
  const [eccentric, startHold, concentric, targetHold] = selected.map((part) => part === "X" ? 1 : Number(part));
  const phases = [
    { key: "concentric", label: "Bewegen", seconds: concentric },
    { key: "target", label: "Ziel halten", seconds: targetHold },
    { key: "eccentric", label: "Ablassen", seconds: eccentric },
    { key: "start", label: "Start halten", seconds: startHold },
  ].filter((phase) => phase.seconds > 0);
  return { label, displayLabel: selected.join("-"), fallback, phases, total: phases.reduce((sum, phase) => sum + phase.seconds, 0) };
}

export function unreadableTempo(value) {
  return typeof value === "string" && value.trim() !== "" && parseTempo(value).fallback;
}

export function tempoAt(tempo, elapsedMs, playing = false) {
  const elapsedSetMs = Math.max(0, elapsedMs);
  const cycleMs = tempo.total * 1000;
  const guidedRepetition = Math.floor(elapsedSetMs / cycleMs) + 1;
  const cycleElapsedMs = elapsedSetMs % cycleMs;
  let time = cycleElapsedMs / 1000;
  for (const phase of tempo.phases) {
    if (time < phase.seconds) {
      const ratio = time / phase.seconds;
      const eased = (1 - Math.cos(Math.PI * ratio)) / 2;
      return {
        phase: phase.key,
        phaseLabel: phase.label,
        phaseProgress: ratio,
        cycleProgress: cycleElapsedMs / cycleMs,
        guidedRepetition,
        elapsedSetMs,
        holdDurationMs: phase.key === "target" || phase.key === "start" ? phase.seconds * 1000 : 0,
        playing,
        position: phase.key === "concentric" ? eased : phase.key === "target" ? 1 : phase.key === "eccentric" ? 1 - eased : 0,
      };
    }
    time -= phase.seconds;
  }
  throw new RangeError("Invalid tempo phase durations");
}

export function positionAt(tempo, progress) {
  return tempoAt(tempo, Math.min(1, Math.max(0, progress)) * tempo.total * 1000);
}

export function tempoEventsBetween(tempo, fromMs, toMs) {
  if (toMs <= fromMs || toMs < 0) return [];
  const cycleMs = tempo.total * 1000;
  const events = [];
  for (let cycle = Math.max(0, Math.floor(fromMs / cycleMs)); cycle <= Math.floor(toMs / cycleMs); cycle++) {
    let atMs = cycle * cycleMs;
    for (const [index, phase] of tempo.phases.entries()) {
      if (atMs > fromMs && atMs <= toMs) {
        if (index === 0) events.push({ type: "repetition-boundary", repetition: cycle + 1, atMs });
        events.push({ type: "phase-transition", phase: phase.key, repetition: cycle + 1, atMs });
      }
      atMs += phase.seconds * 1000;
    }
  }
  return events;
}

export function createTempoClock(initialElapsedMs = 0) {
  let elapsed = initialElapsedMs;
  let startedAt = null;
  const read = (now) => elapsed + (startedAt === null ? 0 : Math.max(0, now - startedAt));
  return {
    read,
    play(now) { if (startedAt === null) startedAt = now; },
    pause(now) { elapsed = read(now); startedAt = null; return elapsed; },
    seek(value, now) { elapsed = value; if (startedAt !== null) startedAt = now; },
    get playing() { return startedAt !== null; },
  };
}
