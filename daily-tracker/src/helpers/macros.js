// Mehr Protein als geplant ist in Ordnung, sonst gelten 10 % Spielraum als knapp
export function macroStatus(key, value, range) {
  const [min, max] = range;
  if (value >= min && (value <= max || key === "P")) return "im Ziel";
  const nearLimit = value < min ? value >= min * 0.9 : value <= max * 1.1;
  return nearLimit ? "knapp daneben" : value < min ? "zu wenig" : "zu viel";
}
