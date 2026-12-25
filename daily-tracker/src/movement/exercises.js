import { exerciseIndex } from "./exerciseIndex.js";

export const exercises = [
  {
    ...exerciseIndex[0],
    targetMuscles: "Vorderer Oberschenkel",
    view: "side",
    equipment: "leg-extension",
    pose: { hip: [168, 190], shoulder: [143, 98], knee: [248, 190] },
    motion: { joint: "knee", start: 95, end: 8, length: 76 },
    description: "Eine sitzende Figur streckt den Unterschenkel aus dem Knie nach vorn.",
    cues: ["Knie auf Höhe der Drehachse einstellen", "Rücken und Gesäß am Polster halten", "Ohne Schwung strecken und kontrolliert ablassen"],
  },
  {
    ...exerciseIndex[1],
    targetMuscles: "Hinterer Oberschenkel",
    view: "side",
    equipment: "lying-leg-curl",
    pose: { hip: [178, 172], shoulder: [86, 172], knee: [258, 172] },
    motion: { joint: "knee", start: 6, end: -112, length: 76 },
    description: "Eine bäuchlings liegende Figur zieht die Ferse zum Gesäß.",
    cues: ["Knie auf Höhe der Drehachse ausrichten", "Hüfte auf der Bank halten", "Polster knapp oberhalb der Ferse einstellen"],
  },
  {
    ...exerciseIndex[2],
    targetMuscles: "Breiter Rückenmuskel",
    view: "side",
    equipment: "lat-pulldown",
    pose: { hip: [150, 214], shoulder: [136, 124], knee: [230, 214] },
    motion: { joint: "hand", start: [176, 28], end: [170, 120], upperArm: 54, forearm: 52 },
    description: "Eine sitzende Figur zieht eine Stange von oben zur oberen Brust.",
    cues: ["Oberschenkel unter dem Polster fixieren", "Ellbogen nach unten führen", "Oberkörper ruhig halten"],
  },
];
