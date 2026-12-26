import { exerciseIndex } from "./exerciseIndex.js";
import { MUSCLE_LABELS } from "./muscleLabels.js";
import { lowerBody } from "./definitions/lowerBody.js";
import { push } from "./definitions/push.js";
import { pull } from "./definitions/pull.js";
import { core } from "./definitions/core.js";

const indexed = (id) => {
  const entry = exerciseIndex.find((item) => item.id === id);
  if (!entry) throw new Error(`Movement is missing from the index: ${id}`);
  return entry;
};

export const exercises = [
  {
    ...indexed("leg-extension"),
    voiceCues: "lift",
    targetMuscles: "Vorderer Oberschenkel",
    view: "side",
    equipment: "leg-extension",
    pose: { hip: [168, 190], shoulder: [143, 98], knee: [248, 190] },
    motion: { joint: "knee", start: 95, end: 8, length: 76 },
    description: "Eine sitzende Figur streckt den Unterschenkel aus dem Knie nach vorn.",
    cues: ["Knie auf Höhe der Drehachse einstellen", "Rücken und Gesäß am Polster halten", "Ohne Schwung strecken und kontrolliert ablassen"],
  },
  {
    ...indexed("lying-leg-curl"),
    targetMuscles: "Hinterer Oberschenkel",
    view: "side",
    equipment: "lying-leg-curl",
    pose: { hip: [178, 172], shoulder: [86, 172], knee: [258, 172] },
    motion: { joint: "knee", start: 6, end: -112, length: 76 },
    description: "Eine bäuchlings liegende Figur zieht die Ferse zum Gesäß.",
    cues: ["Knie auf Höhe der Drehachse ausrichten", "Hüfte auf der Bank halten", "Polster knapp oberhalb der Ferse einstellen"],
  },
  {
    ...indexed("lat-pulldown"),
    targetMuscles: "Breiter Rückenmuskel",
    view: "side",
    equipment: "lat-pulldown",
    pose: { hip: [150, 214], shoulder: [136, 124], knee: [230, 214] },
    motion: { joint: "hand", start: [176, 28], end: [170, 120], upperArm: 54, forearm: 52 },
    description: "Eine sitzende Figur zieht eine Stange von oben zur oberen Brust.",
    cues: ["Oberschenkel unter dem Polster fixieren", "Ellbogen nach unten führen", "Oberkörper ruhig halten"],
  },
  ...[...lowerBody, ...push, ...pull, ...core].map((definition) => ({
    ...definition,
    ...indexed(definition.id),
    targetMuscles: definition.muscles.map((muscle) => MUSCLE_LABELS[muscle]).join(", "),
  })),
];
