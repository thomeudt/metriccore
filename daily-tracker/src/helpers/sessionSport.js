export function sportTab(sport) {
  const name = typeof sport === "string" ? sport.trim().toLowerCase() : "";
  if (["strength", "gym", "kraft"].includes(name)) return "gym";
  if (["ride", "cycling", "bike", "rad"].includes(name)) return "ride";
  return "other";
}

export function sportLabel(sport) {
  const tab = sportTab(sport);
  return tab === "gym" ? "Kraft" : tab === "ride" ? "Rad" : "Weitere";
}
