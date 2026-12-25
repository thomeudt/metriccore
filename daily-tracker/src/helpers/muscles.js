// Ordnet Uebungsnamen (deutsch und englisch) den Muskelgruppen aus dem Plan zu.
// Die Schluessel im Plan aendern sich, deshalb wird auch der Schluessel per Muster erkannt.
const GROUPS = [
  { key: /quad/i, label: "Quads", catalogMuscles: ["quadriceps"], match: /leg extension|beinstrecker|squat|kniebeuge|hack|\btke\b|leg press|beinpresse/i, not: /calf|wade/i },
  { key: /gastro/i, label: "Gastrocnemius", match: /calf|waden/i, not: /seated|sitzend|soleus/i },
  { key: /soleus/i, label: "Soleus", match: /soleus|seated calf|waden.*sitzend/i },
  { key: /calves|calf|waden/i, label: "Waden", catalogMuscles: ["calves"], match: /calf|waden|soleus|tibialis/i },
  { key: /delt|schulter/i, label: "Seitl./hint. Delts", match: /lateral raise|seitheben|rear delt|reverse pec|reverse fly|face pull/i },
  { key: /^lats?($|_)|latissimus/i, label: "Lat", catalogMuscles: ["lats"], match: /\blat\b|latzug|pulldown/i },
  { key: /arm|trizeps|triceps|bizeps|biceps/i, label: "Arme", catalogMuscles: ["biceps", "triceps"], match: /tri[cz]eps|bi[cz]eps|pressdown|pushdown|curl|skull/i, not: /leg curl|beinbeuger|no biceps/i },
];

export function muscleGroup(key) {
  return GROUPS.find((g) => g.key.test(String(key))) ?? null;
}

export function matchesGroup(exercise, group) {
  const name = String(exercise ?? "");
  return !!group && group.match.test(name) && !group.not?.test(name);
}
