const DEFAULT_TEMPO = "2010";

export function parseTempo(value) {
  const input = typeof value === "string" ? value.trim().toUpperCase() : "";
  const valid = /^[0-9X]{4}$/.test(input);
  const durations = valid ? [...input].map((part) => part === "X" ? 1 : Number(part)) : [];
  const fallback = !valid || durations[0] === 0 || durations[2] === 0;
  const label = fallback ? DEFAULT_TEMPO : input;
  const [eccentric, startHold, concentric, targetHold] = [...label].map((part) => part === "X" ? 1 : Number(part));
  const phases = [
    { key: "concentric", label: "Bewegen", seconds: concentric },
    { key: "target", label: "Ziel halten", seconds: targetHold },
    { key: "eccentric", label: "Ablassen", seconds: eccentric },
    { key: "start", label: "Start halten", seconds: startHold },
  ].filter((phase) => phase.seconds > 0);
  return { label, fallback, phases, total: phases.reduce((sum, phase) => sum + phase.seconds, 0) };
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
