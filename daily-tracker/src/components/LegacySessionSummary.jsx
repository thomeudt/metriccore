import React from "react";

const scalar = (value) => typeof value === "string" || (typeof value === "number" && Number.isFinite(value))
  ? String(value) : "";

export default function LegacySessionSummary({ data, planned }) {
  const flag = planned ? "planned" : "done";
  const gym = data.gym;
  const ride = data.ride;
  const targets = planned ? gym?.targets : gym?.sets;
  return (
    <div>
      {gym && (gym[flag] !== false || targets?.length) ? <article>
        <h3>{planned ? "Geplant" : "Erfasst"} · {scalar(gym.session_type) || "Kraft"}</h3>
        {gym[flag] == null ? <p>Status unbekannt</p> : null}
        {gym[flag] === false ? <p>{planned ? "Nicht geplant" : "Nicht als erledigt markiert"}</p> : null}
        {Array.isArray(targets) ? targets.map((set, index) => (
          <p key={index}>{scalar(set?.exercise) || "Übung unbekannt"}
            {planned ? ` · ${scalar(set?.sets) || "Satzvorgabe unbekannt"}` : ` · ${scalar(set?.reps) || "?"} Wdh.`}
            {scalar(set?.load) ? ` · ${scalar(set.load)}${planned ? "" : " kg"}` : " · Last unbekannt"}
            {scalar(set?.RIR) ? ` · RIR ${scalar(set.RIR)}` : ""}
          </p>
        )) : null}
      </article> : null}
      {ride && ride[flag] !== false ? <article>
        <h3>{planned ? "Geplant" : "Erfasst"} · {scalar(ride.type) || "Rad"}</h3>
        {ride[flag] == null ? <p>Status unbekannt</p> : null}
        {scalar(planned ? ride.targets?.duration_min : ride.duration_min)
          ? <p>Dauer: {scalar(planned ? ride.targets.duration_min : ride.duration_min)} min</p> : null}
      </article> : null}
    </div>
  );
}
