// Gelenkfigur: Eine Bewegung besteht aus einer Start- und einer Zielhaltung.
// Alle Koerpermasse sind fest. Haltungen nennen Winkel (0 = rechts, 90 = unten) oder
// Zielpunkte fuer Hand und Fuss, aus denen Ellbogen und Knie berechnet werden.
// 0 ist die Position vor der konzentrischen Phase, 1 die Zielposition danach.
import { cable, circle, elbow as solveJoint, line, mix, pointAt, pulley, rect, ring, stack } from "./shapes.js";

export const BODY = {
  torso: 92, head: 38, headRadius: 17, thigh: 78, shank: 76, foot: 24, upperArm: 54, forearm: 52,
  shoulderHalf: 28, hipHalf: 14,
};
const WIDTH = { torso: 38, thigh: 31, shank: 22, foot: 13, upperArm: 18, forearm: 15 };

export function interpolate(start, end, t) {
  if (end === undefined) return start;
  if (typeof start === "number") return start + (end - start) * t;
  if (Array.isArray(start)) return start.map((value, i) => interpolate(value, end[i], t));
  if (start && typeof start === "object") {
    return Object.fromEntries(Object.keys(start).map((key) => [key, interpolate(start[key], end[key], t)]));
  }
  return start;
}

const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k];
const offset = (length, degrees) => pointAt([0, 0], length, degrees);

// Punkt: [x, y], [Gelenk, dx, dy], { center, radius, angle } oder { from, to }
function resolve(point, joints, t = 0) {
  if (Array.isArray(point)) {
    if (typeof point[0] !== "string") return point;
    if (!joints[point[0]]) throw new RangeError(`Unknown joint: ${point[0]}`);
    return add(joints[point[0]], [point[1] ?? 0, point[2] ?? 0]);
  }
  if (point.center) return pointAt(resolve(point.center, joints, t), point.radius, point.angle);
  return mix(resolve(point.from, joints, t), resolve(point.to, joints, t), t);
}

function limb(origin, spec, lengths, bend, joints) {
  if (spec.target) {
    const end = resolve(spec.target, joints);
    return [solveJoint(origin, end, lengths[0], lengths[1], spec.bend ?? bend), end];
  }
  const middle = pointAt(origin, lengths[0], spec.upper);
  return [middle, pointAt(middle, lengths[1], spec.lower)];
}

function solveSide(pose, size) {
  const curl = pose.curl ?? 0;
  const lower = offset(size.torso / 2, pose.torso), upper = offset(size.torso / 2, pose.torso + curl);
  const leg = pose.leg ?? {};
  const footAngle = pose.foot ?? 0;
  const j = {};
  if (pose.toe) j.ankle = add(pose.toe, offset(size.foot, footAngle), -1);
  if (pose.ankle) j.ankle = pose.ankle;
  if (pose.hip) j.hip = pose.hip;
  else if (pose.shoulder) j.hip = add(add(pose.shoulder, lower, -1), upper, -1);
  else if (pose.knee) j.hip = add(pose.knee, offset(size.thigh, leg.upper), -1);
  else if (j.ankle) j.hip = add(add(j.ankle, offset(size.shank, leg.lower), -1), offset(size.thigh, leg.upper), -1);
  else throw new RangeError("Pose needs an anchor");
  j.waist = add(j.hip, lower);
  j.shoulder = add(j.waist, upper);
  j.head = pointAt(j.shoulder, size.head, pose.head ?? pose.torso + curl);
  const legSpec = j.ankle && pose.hip ? { ...leg, target: leg.target ?? j.ankle } : leg;
  [j.knee, j.ankle] = limb(j.hip, legSpec, [size.thigh, size.shank], -1, j);
  j.toe = pointAt(j.ankle, size.foot, footAngle);
  const shift = [-4, -3];
  if (pose.farLeg) [j.farKnee, j.farAnkle] = limb(j.hip, pose.farLeg, [size.thigh, size.shank], -1, j);
  else [j.farKnee, j.farAnkle] = [add(j.knee, shift), add(j.ankle, shift)];
  j.farHip = pose.farLeg ? j.hip : add(j.hip, shift);
  j.farToe = pointAt(j.farAnkle, size.foot, pose.farLeg?.foot ?? footAngle);
  const absolute = (arm) => arm.relative
    ? { upper: pose.torso + curl + arm.upper, lower: pose.torso + curl + arm.lower } : arm;
  [j.elbow, j.hand] = limb(j.shoulder, absolute(pose.arm), [size.upperArm, size.forearm], 1, j);
  if (pose.farArm) [j.farElbow, j.farHand] = limb(j.shoulder, absolute(pose.farArm), [size.upperArm, size.forearm], 1, j);
  else [j.farElbow, j.farHand] = [add(j.elbow, shift), add(j.hand, shift)];
  j.farShoulder = pose.farArm ? j.shoulder : add(j.shoulder, shift);
  return j;
}

const mirror = (spec) => spec && {
  ...spec,
  ...(spec.upper !== undefined && { upper: 180 - spec.upper, lower: 180 - spec.lower }),
};

// Front-, Rueck- und Draufsicht: rechte Bildseite angegeben, linke gespiegelt oder eigens benannt
function solvePlane(pose, size, top) {
  const j = {};
  const [x, y] = pose.center;
  const half = size.shoulderHalf;
  if (top) {
    j.neck = [x, y];
    j.head = [x, y - 2];
    j.pelvis = [x, y];
  } else {
    j.pelvis = [x, y];
    j.neck = [x, y - size.torso * (pose.torsoScale ?? 1)];
    j.head = add(j.neck, pose.headOffset ?? [0, -size.head]);
  }
  for (const [side, sign] of [["R", 1], ["L", -1]]) {
    const own = (key) => {
      const spec = pose[key + side] ?? pose[key];
      if (!spec) return null;
      if (sign === 1 || pose[key + side]) return spec;
      const flipped = mirror(spec);
      if (Array.isArray(spec.target)) {
        flipped.target = typeof spec.target[0] === "string"
          ? spec.target : [2 * x - spec.target[0], spec.target[1]];
      }
      return flipped;
    };
    j["shoulder" + side] = add(j.neck, [sign * half, 0]);
    j["hip" + side] = add(j.pelvis, [sign * size.hipHalf, 0]);
    const arm = own("arm");
    const scale = pose.armScale ?? 1;
    [j["elbow" + side], j["hand" + side]] = limb(j["shoulder" + side], arm,
      [size.upperArm * scale, size.forearm * scale], sign * (arm.bend ?? 1), j);
    const leg = own("leg");
    if (leg) {
      if (top) j["knee" + side] = pointAt(j["hip" + side], size.thigh, leg.upper);
      else {
        [j["knee" + side], j["ankle" + side]] = limb(j["hip" + side], leg, [size.thigh, size.shank], -sign, j);
        j["toe" + side] = add(j["ankle" + side], [sign * 7, 5]);
      }
    }
  }
  return j;
}

function measures(scale) {
  return Object.fromEntries(Object.entries(BODY).map(([key, value]) => [key, value * scale]));
}

export function rigJoints(exercise, t) {
  const { rig, view } = exercise;
  const pose = interpolate(rig.start, { ...rig.start, ...rig.end }, t);
  const size = measures(rig.scale ?? 0.8);
  return view === "side" ? solveSide(pose, size) : solvePlane(pose, size, view === "top");
}

// Gliedmassen als [Name, von, bis, Breite]
function sideSegments(j, w) {
  return {
    far: [
      ["farThigh", j.farHip, j.farKnee, w.thigh], ["farShank", j.farKnee, j.farAnkle, w.shank], ["farFoot", j.farAnkle, j.farToe, w.foot],
      ["farUpperArm", j.farShoulder, j.farElbow, w.upperArm], ["farForearm", j.farElbow, j.farHand, w.forearm],
    ],
    trunk: [["lowerTorso", j.hip, j.waist, w.torso], ["upperTorso", j.waist, j.shoulder, w.torso]],
    legs: [["thigh", j.hip, j.knee, w.thigh], ["shank", j.knee, j.ankle, w.shank], ["foot", j.ankle, j.toe, w.foot]],
    arms: [["upperArm", j.shoulder, j.elbow, w.upperArm], ["forearm", j.elbow, j.hand, w.forearm]],
  };
}

function planeSegments(j, w, top) {
  const both = (list) => ["R", "L"].flatMap((side) => list
    .filter(([, a, b]) => j[a + side] && j[b + side])
    .map(([name, a, b, width]) => [name + side, j[a + side], j[b + side], width]));
  return {
    far: [],
    trunk: top
      ? [["shoulders", j.shoulderL, j.shoulderR, w.torso * 0.85]]
      : [["torso", j.pelvis, j.neck, w.torso * 1.25], ["shoulders", j.shoulderL, j.shoulderR, w.upperArm]],
    legs: both(top ? [["thigh", "hip", "knee", w.thigh]]
      : [["thigh", "hip", "knee", w.thigh * 0.85], ["shank", "knee", "ankle", w.shank], ["foot", "ankle", "toe", w.foot]]),
    arms: both([["upperArm", "shoulder", "elbow", w.upperArm], ["forearm", "elbow", "hand", w.forearm]]),
  };
}

// Abschnitt entlang einer Gliedmasse, seitlich versetzt. side: 1 = Vorderseite, -1 = Rueckseite
function along(from, to, start, end, shift, width) {
  const dx = to[0] - from[0], dy = to[1] - from[1], length = Math.hypot(dx, dy);
  const normal = [dy / length * shift, -dx / length * shift];
  return line(add(mix(from, to, start), normal), add(mix(from, to, end), normal), width);
}

function sideMuscles(key, j, s) {
  const trunk = (a, b, shift, width) => {
    const at = (f) => f <= 0.5 ? mix(j.hip, j.waist, f * 2) : mix(j.waist, j.shoulder, f * 2 - 1);
    const middle = a < 0.5 && b > 0.5 ? [a, 0.5, b] : [a, b];
    return middle.slice(1).map((f, i) => along(at(middle[i]), at(f), 0, 1, -shift * s, width * s));
  };
  switch (key) {
    case "quadriceps": return { legs: [along(j.hip, j.knee, 0.14, 0.88, 8 * s, 11 * s)] };
    case "hamstrings": return { legs: [along(j.hip, j.knee, 0.16, 0.9, -8 * s, 11 * s)] };
    case "glutes": return { legs: [along(j.hip, j.shoulder, -0.06, 0.12, 10 * s, 15 * s)] };
    case "calves": return { legs: [along(j.knee, j.ankle, 0.12, 0.58, -5.5 * s, 9 * s)] };
    case "chest": return { trunk: trunk(0.52, 0.88, 13, 12) };
    case "core": return { trunk: trunk(0.12, 0.58, 11, 11) };
    case "hip_flexors": return { trunk: trunk(0.01, 0.1, 9, 14) };
    case "lats": return { trunk: trunk(0.36, 0.72, -11, 12) };
    case "upper_back": return { trunk: trunk(0.76, 0.94, -11, 13) };
    case "lower_back": return { trunk: trunk(0.14, 0.42, -12, 9) };
    case "shoulders": return { arms: [along(j.shoulder, j.elbow, -0.02, 0.24, 0, 15 * s)] };
    case "biceps": return { arms: [along(j.shoulder, j.elbow, 0.24, 0.86, 3.5 * s, 8 * s)] };
    case "triceps": return { arms: [along(j.shoulder, j.elbow, 0.2, 0.86, -3.5 * s, 8 * s)] };
    case "forearms": return { arms: [along(j.elbow, j.hand, 0.1, 0.62, 0, 9 * s)] };
    default: throw new RangeError(`No side marking for muscle: ${key}`);
  }
}

function planeMuscles(key, j, s, view) {
  const both = (make) => [make("R", 1), make("L", -1)];
  const across = (dy, half, width) => [line(add(j.neck, [-half * s, dy * s]), add(j.neck, [half * s, dy * s]), width * s)];
  switch (key) {
    case "shoulders": return { arms: both((side) => along(j["shoulder" + side], j["elbow" + side], -0.02, 0.24, 0, 14 * s)) };
    case "upper_back": return view === "top" ? { trunk: across(9, 20, 11) } : { trunk: across(view === "back" ? 14 : 2, 15, 13) };
    case "chest": return { trunk: across(-9, 20, 11) };
    case "core": return view === "top" ? { trunk: across(13, 19, 9) }
      : { trunk: [line(mix(j.pelvis, j.neck, 0.16), mix(j.pelvis, j.neck, 0.56), 22 * s)] };
    case "lats": return { trunk: both((side, sign) =>
      line(add(mix(j.pelvis, j.neck, 0.38), [sign * 11 * s, 0]), add(mix(j.pelvis, j.neck, 0.74), [sign * 15 * s, 0]), 11 * s)) };
    case "adductors": return { legs: both((side, sign) => along(j["hip" + side], j["knee" + side], 0.14, 0.82, -sign * 8 * s, 10 * s)) };
    case "glutes": return { legs: both((side, sign) => along(j["hip" + side], j["knee" + side], 0.12, 0.36, sign * 9 * s, 12 * s)) };
    default: throw new RangeError(`No ${view} marking for muscle: ${key}`);
  }
}

const EQUIPMENT = {
  line: ([from, to, width], at) => [line(at(from), at(to), width)],
  bar: ([point, radius = 6], at) => [circle(at(point), radius)],
  box: ([point, width, height], at) => { const [x, y] = at(point); return [rect(x, y, width, height)]; },
  pad: ([point, radius = 9], at) => [circle(at(point), radius)],
  plate: ([point, radius = 26], at) => [ring(at(point), radius, 5), circle(at(point), 5)],
  cable: ([from, to], at) => [cable(at(from), at(to)), pulley(at(from))],
  stack: ([x, y, lift], at, t) => stack(x, y, t, lift),
  // Hantel von der Seite: Achse in der Bildebene, Winkel in Grad
  dumbbell: ([point, tilt = 0], at, t) => {
    const angle = typeof tilt === "number" ? tilt : interpolate(tilt.from, tilt.to, t);
    const center = at(point), a = pointAt(center, 11, angle), b = pointAt(center, -11, angle);
    const cap = (p) => line(pointAt(p, 5, angle + 90), pointAt(p, -5, angle + 90), 7);
    return [line(a, b, 4), cap(a), cap(b)];
  },
};

export function rigGeometry(exercise, t) {
  const { rig, view } = exercise;
  const s = rig.scale ?? 0.8, top = view === "top";
  const w = Object.fromEntries(Object.entries(WIDTH).map(([key, value]) => [key, value * s]));
  const segmentsOf = (j) => view === "side" ? sideSegments(j, w) : planeSegments(j, w, top);
  const joints = rigJoints(exercise, t), startJoints = rigJoints(exercise, 0), targetJoints = rigJoints(exercise, 1);
  const segments = segmentsOf(joints), startSegments = segmentsOf(startJoints), targetSegments = segmentsOf(targetJoints);
  const at = (point) => resolve(point, joints, t);
  const draw = (items = []) => items.flatMap(([kind, ...args]) => {
    if (!EQUIPMENT[kind]) throw new RangeError(`Unknown equipment: ${kind}`);
    return EQUIPMENT[kind](args, at, t);
  });
  const shapes = (list) => list.map(([, from, to, width]) => line(from, to, width));
  const moves = (name, group) => {
    const a = startSegments[group].find((item) => item[0] === name), b = targetSegments[group].find((item) => item[0] === name);
    return Math.max(Math.hypot(a[1][0] - b[1][0], a[1][1] - b[1][1]), Math.hypot(a[2][0] - b[2][0], a[2][1] - b[2][1])) > 3;
  };
  const ghost = ["trunk", "legs", "arms", "far"].flatMap((group) =>
    group === "far" && !rig.ghostFar ? [] : shapes(targetSegments[group].filter(([name]) => moves(name, group))));
  if (Math.hypot(startJoints.head[0] - targetJoints.head[0], startJoints.head[1] - targetJoints.head[1]) > 3) {
    ghost.push(circle(targetJoints.head, BODY.headRadius * s));
  }
  const marks = { trunk: [], legs: [], arms: [] };
  for (const key of exercise.muscles) {
    const found = view === "side" ? sideMuscles(key, joints, s) : planeMuscles(key, joints, s, view);
    for (const [group, list] of Object.entries(found)) marks[group].push(...list);
  }
  const arms = shapes(segments.arms);
  const trunk = [...shapes(segments.trunk), ...(top ? [] : [circle(joints.head, BODY.headRadius * s)])];
  return {
    joints,
    layers: [
      { tone: "ink", shapes: [...(top ? [] : [line([10, 284], [390, 284], 4)]), ...draw(rig.behind)] },
      { tone: "ghost", shapes: ghost },
      { tone: "far", shapes: shapes(segments.far) },
      ...(top ? [{ tone: "figure", shapes: shapes(segments.legs) }, { tone: "muscle", shapes: marks.legs }] : []),
      { tone: "figure", shapes: trunk },
      { tone: "muscle", shapes: marks.trunk },
      ...(top ? [] : [{ tone: "figure", shapes: shapes(segments.legs) }, { tone: "muscle", shapes: marks.legs }]),
      // Heller Rand trennt den Arm vom gleichfarbigen Rumpf
      { tone: "surface", shapes: arms.map((shape) => ({ ...shape, width: shape.width + 4 })) },
      { tone: "figure", shapes: arms },
      { tone: "muscle", shapes: marks.arms },
      ...(top ? [{ tone: "surface", shapes: [circle(joints.head, BODY.headRadius * s + 2)] }, { tone: "figure", shapes: [circle(joints.head, BODY.headRadius * s)] }] : []),
      { tone: "ink", shapes: draw(rig.front) },
      { tone: "axis", shapes: (rig.axes ?? []).map((point) => circle(at(point), 4)) },
    ].filter((layer) => layer.shapes.length),
  };
}
