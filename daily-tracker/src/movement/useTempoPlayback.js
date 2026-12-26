import { useCallback, useEffect, useRef, useState } from "react";
import { createTempoClock, tempoAt, tempoEventsBetween } from "./tempo.js";

export function useTempoPlayback(tempo, { autoplay = false, preparationMs = 0, onEvents, onProgress } = {}) {
  const [clock] = useState(() => createTempoClock(-preparationMs));
  const [elapsed, setElapsed] = useState(-preparationMs);
  const [playing, setPlaying] = useState(() => autoplay && !document.hidden);
  const eventsRef = useRef(onEvents);
  const progressRef = useRef(onProgress);
  const previousRef = useRef(-preparationMs);
  useEffect(() => { eventsRef.current = onEvents; }, [onEvents]);
  useEffect(() => { progressRef.current = onProgress; }, [onProgress]);

  const report = useCallback((current) => {
    const events = tempoEventsBetween(tempo, previousRef.current, current);
    progressRef.current?.(previousRef.current, current);
    if (events.length) eventsRef.current?.(events, current);
    previousRef.current = current;
  }, [tempo]);
  const pause = useCallback(() => {
    const current = clock.pause(performance.now());
    report(current);
    setElapsed(current);
    setPlaying(false);
  }, [clock, report]);
  const play = useCallback(() => {
    if (document.hidden) return;
    clock.play(performance.now());
    setPlaying(true);
  }, [clock]);
  const seek = useCallback((value) => {
    clock.seek(value, performance.now());
    previousRef.current = value;
    setElapsed(value);
  }, [clock]);

  useEffect(() => {
    const onVisibilityChange = () => { if (document.hidden) pause(); };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [pause]);

  useEffect(() => {
    if (!playing) return undefined;
    clock.play(performance.now());
    report(clock.read(performance.now()));
    let frame;
    const tick = () => {
      const current = clock.read(performance.now());
      report(current);
      setElapsed(current);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      clock.pause(performance.now());
    };
  }, [clock, playing, report]);

  return {
    ...tempoAt(tempo, elapsed, playing),
    elapsed,
    preparing: elapsed < 0,
    preparationSeconds: Math.max(0, Math.ceil(-elapsed / 1000)),
    play, pause, seek,
  };
}
