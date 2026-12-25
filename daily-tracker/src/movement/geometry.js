import { rigGeometry } from "./rig.js";
import { backrest, cable, circle, elbow, lever, line, mix, pad, pointAt, pulley, rect, seat, stack } from "./shapes.js";

const radians = (degrees) => degrees * Math.PI / 180;

export function exerciseGeometry(exercise, value) {
  if (!Number.isFinite(value)) throw new TypeError("Progress must be a finite number");
  const t = Math.max(0, Math.min(1, value));
  if (exercise.rig) return rigGeometry(exercise, t);
  const { hip, shoulder, knee } = exercise.pose;
  const motion = exercise.motion;
  const equipment = [line([10, 284], [390, 284], 4)];
  const body = [], bodyFar = [], ghost = [], detail = [];
  let joint, movingEnd, targetEnd, muscle;
  if (motion.joint === "knee") {
    const endpoint = (p) => pointAt(knee, motion.length, motion.start + (motion.end - motion.start) * p);
    movingEnd = endpoint(t);
    targetEnd = endpoint(1);
    joint = knee;
    const angle = motion.start + (motion.end - motion.start) * t;
    const footOffset = exercise.equipment === "lying-leg-curl" ? 90 : -90;
    const footAngle = angle + footOffset;
    const targetAngle = motion.end + footOffset;
    const foot = pointAt(movingEnd, 24, footAngle);
    const targetFoot = pointAt(targetEnd, 24, targetAngle);
    ghost.push(line(knee, targetEnd, 23), line(targetEnd, targetFoot, 13));
    bodyFar.push(line([hip[0] - 3, hip[1] - 5], [knee[0] - 3, knee[1] - 5], 30),
      line([knee[0] - 3, knee[1] - 5], [movingEnd[0] - 3, movingEnd[1] - 5], 20));
    body.push(line(shoulder, hip, 38), line(hip, knee, 33), line(knee, movingEnd, 23), line(movingEnd, foot, 13));
    muscle = { from: hip, to: knee, width: 10 };
    const padBase = mix(knee, movingEnd, 0.84);
    const padCenter = [padBase[0] + 20 * Math.sin(radians(angle)), padBase[1] - 20 * Math.cos(radians(angle))];
    equipment.push(lever(knee, padCenter));
    detail.push(pad(padCenter), circle(knee, 7));
    if (exercise.equipment === "leg-extension") {
      const hand = [185, 195], armJoint = elbow(shoulder, hand, 54, 56, -1);
      bodyFar.push(line(shoulder, armJoint, 17), line(armJoint, hand, 14));
      equipment.push(...stack(46, 190, t), line([112, 82], [112, 268], 5), line([112, 268], [248, 268], 5),
        backrest([118, 84], [146, 204]), seat(140, 207, 96));
      body.push(circle([152, 58], 19));
    } else {
      const hand = [108, 236], armJoint = elbow(shoulder, hand, 50, 42);
      bodyFar.push(line(shoulder, armJoint, 17), line(armJoint, hand, 14));
      equipment.push(...stack(336, 192, t), rect(58, 193, 184, 12), line([92, 205], [92, 280], 5),
        line([214, 205], [214, 280], 5));
      body.push(circle([44, 166], 19));
    }
  } else {
    const hand = (p) => mix(motion.start, motion.end, p);
    movingEnd = hand(t);
    targetEnd = hand(1);
    joint = elbow(shoulder, movingEnd, motion.upperArm, motion.forearm);
    const targetElbow = elbow(shoulder, targetEnd, motion.upperArm, motion.forearm);
    equipment.push(line([310, 14], [310, 280], 5), line([174, 14], [354, 14], 5),
      ...stack(336, 186, t, 44), cable([176, 16], movingEnd), pulley([176, 16]), seat(118, 231, 82),
      line([158, 242], [158, 280], 6), line([234, 192], [310, 192], 5), seat(206, 186, 42));
    ghost.push(line(shoulder, targetElbow, 18), line(targetElbow, targetEnd, 15));
    bodyFar.push(line([shoulder[0] - 4, shoulder[1] - 4], [joint[0] - 4, joint[1] - 4], 16),
      line([joint[0] - 4, joint[1] - 4], [movingEnd[0] - 4, movingEnd[1] - 4], 13));
    body.push(line(shoulder, hip, 40), circle([148, 82], 19), line(hip, knee, 32),
      line(knee, [232, 272], 22), line([232, 272], [256, 274], 13),
      line(shoulder, joint, 18), line(joint, movingEnd, 15));
    detail.push(line([movingEnd[0] - 16, movingEnd[1]], [movingEnd[0] + 16, movingEnd[1]], 5));
    muscle = { from: [shoulder[0] + 8, shoulder[1] + 5], to: [hip[0] + 8, hip[1] - 8], width: 12 };
  }
  const axis = motion.joint === "knee" ? knee : shoulder;
  return { equipment, body, bodyFar, ghost, detail, muscle, joint, axis, movingEnd, targetEnd };
}
