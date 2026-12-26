import React, { useEffect, useState } from "react";
import { getVoiceMode, playVoice } from "../audio/voice.js";

const MAX_SECONDS = 15 * 60;

// Zaehlt die Pause seit dem letzten Satz hoch
export default function RestTimer({ since, plannedSeconds, announcementsEnabled = false }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - since) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [since]);
  useEffect(() => {
    if (!announcementsEnabled || !Number.isFinite(plannedSeconds) || plannedSeconds <= 0 ||
        getVoiceMode() === "off") return undefined;
    const now = Date.now();
    const cues = [
      ...(plannedSeconds >= 20 ? [{ name: "rest-ten-seconds", at: since + (plannedSeconds - 10) * 1000 }] : []),
      { name: "next-set", at: since + plannedSeconds * 1000 },
    ];
    let hiddenSince = document.hidden ? now : null;
    const onVisibilityChange = () => {
      if (document.hidden) {
        hiddenSince = Date.now();
      } else if (hiddenSince !== null) {
        for (const cue of cues) {
          if (cue.at >= hiddenSince && cue.at <= Date.now()) cue.discarded = true;
        }
        hiddenSince = null;
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    const timers = cues.filter((cue) => cue.at > now).map((cue) => setTimeout(() => {
      const late = Date.now() - cue.at;
      if (!document.hidden && !cue.discarded && late <= 300) void playVoice(cue.name, performance.now() - late);
    }, cue.at - now));
    return () => {
      timers.forEach(clearTimeout);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [since, plannedSeconds, announcementsEnabled]);
  if (seconds > MAX_SECONDS) return null;
  return <span role="timer">Pause {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>;
}
