// Reine Zeichenbausteine ohne DOM, gemeinsam fuer Pilot und Gelenkfigur
const radians = (degrees) => degrees * Math.PI / 180;
export const pointAt = (origin, length, degrees) => [
  origin[0] + length * Math.cos(radians(degrees)),
  origin[1] + length * Math.sin(radians(degrees)),
];
export const mix = (a, b, t) => a.map((value, i) => value + (b[i] - value) * t);
export const line = (from, to, width = 4) => ({ kind: "line", from, to, width });
export const rect = (x, y, width, height) => ({ kind: "rect", x, y, width, height });
export const circle = (center, radius) => ({ kind: "circle", center, radius });
export const ring = (center, radius, width = 4) => ({ kind: "ring", center, radius, width });
export const seat = (x, y, width) => rect(x, y, width, 11);
export const backrest = (from, to) => line(from, to, 11);
export const lever = (from, to) => line(from, to, 4);
export const pad = (center) => circle(center, 9);
export const cable = (from, to) => line(from, to, 2);
export const pulley = (center) => circle(center, 5);

export function elbow(shoulder, hand, upper, lower, bend = 1) {
  const dx = hand[0] - shoulder[0], dy = hand[1] - shoulder[1];
  const distance = Math.hypot(dx, dy);
  if (distance === 0 || distance > upper + lower || distance < Math.abs(upper - lower)) {
    throw new RangeError("Hand position is outside the arm's reach");
  }
  const along = (upper * upper - lower * lower + distance * distance) / (2 * distance);
  const perpendicular = Math.sqrt(Math.max(0, upper * upper - along * along));
  return [
    shoulder[0] + dx * along / distance - bend * dy * perpendicular / distance,
    shoulder[1] + dy * along / distance + bend * dx * perpendicular / distance,
  ];
}

export function stack(x, y, progress, lift = 34) {
  return [
    line([x - 6, y - 96], [x - 6, y + 44], 3),
    line([x + 42, y - 96], [x + 42, y + 44], 3),
    ...Array.from({ length: 7 }, (_, index) =>
      rect(x, y + index * 6.4 - (index < 3 ? lift * progress : 0), 36, 5)),
    line([x + 18, y - lift * progress], [x + 18, y - 96], 2),
  ];
}
