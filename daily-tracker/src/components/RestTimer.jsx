import React, { useEffect, useState } from "react";

const MAX_SECONDS = 15 * 60;

// Zaehlt die Pause seit dem letzten Satz hoch
export default function RestTimer({ since }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - since) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [since]);
  if (seconds > MAX_SECONDS) return null;
  return <span role="timer">Pause {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</span>;
}
