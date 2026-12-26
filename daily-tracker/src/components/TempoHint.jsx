import React from "react";
import { unreadableTempo } from "../movement/tempo.js";

export default function TempoHint({ value, id }) {
  return <small id={id} className={unreadableTempo(value) ? "notice is-error" : "quiet"}>
    Ablassen, Halten, Heben, Halten, z. B. 3010
    {unreadableTempo(value) && " – Tempo nicht lesbar; Speichern ist trotzdem möglich."}
  </small>;
}
