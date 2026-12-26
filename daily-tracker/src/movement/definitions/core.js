// Rumpf und Tragen. Winkel und Geraete sind Schaetzungen, siehe docs/movement-visualization.md
const HANG = { upper: 90, lower: 90 };
const HOLD = "Halteübung: Position 0 ist die Ablage, Position 1 die Halteposition. Die Wiederholungsführung passt nur bedingt.";

export const core = [
  {
    id: "back-extension", voiceCues: "lift", view: "side", muscles: ["lower_back", "glutes"], shownWith: "45-Grad-Rückenstrecker",
    rig: {
      start: { ankle: [112, 260], leg: { upper: 137, lower: 137 }, foot: 47, torso: 52, arm: { relative: true, upper: 150, lower: 40 } },
      end: { torso: -42 },
      behind: [["line", [88, 270], [130, 282], 7], ["line", [176, 212], [218, 172], 12], ["line", [198, 196], [198, 282], 6], ["line", [96, 282], [250, 282], 6]],
      front: [["pad", ["ankle", -14, -15], 8]],
    },
    description: "Eine Figur am Rückenstrecker richtet den hängenden Oberkörper auf, bis er mit den Beinen eine Linie bildet.",
    cues: ["Polster unterhalb der Hüftbeuge einstellen", "Rücken gerade halten, aus der Hüfte bewegen", "Oben nicht ins Hohlkreuz gehen"],
    openPoints: ["Dargestellt mit geradem Rücken. Varianten mit bewusst gerundetem Rücken weichen ab."],
  },
  {
    id: "plank", voiceCues: "static", view: "side", muscles: ["core"], shownWith: "Körpergewicht",
    rig: {
      start: { toe: [101, 281], foot: 80, leg: { upper: 176, lower: 186 }, torso: -24, arm: { upper: 90, lower: 0 } },
      end: { leg: { upper: 171, lower: 171 }, torso: -9 },
    },
    description: "Eine Figur hebt sich aus der Ablage in den Unterarmstütz und hält den Körper gestreckt.",
    cues: ["Ellbogen unter den Schultern", "Körper von Kopf bis Ferse gestreckt halten", "Ruhig weiteratmen"],
    openPoints: [HOLD],
  },
  {
    id: "side-plank", voiceCues: "static", view: "side", muscles: ["core"], shownWith: "Körpergewicht",
    rig: {
      start: { ankle: [98, 268], leg: { upper: 178, lower: 184 }, foot: -50, torso: -33, arm: { upper: -88, lower: -88 }, farArm: { upper: 90, lower: 2 } },
      end: { leg: { upper: 169, lower: 169 }, torso: -11 },
    },
    description: "Eine Figur hebt die Hüfte in den Seitstütz auf dem Unterarm, der obere Arm zeigt nach oben.",
    cues: ["Ellbogen unter der Schulter", "Hüfte hoch und in einer Linie halten", "Ruhig weiteratmen"],
    openPoints: [HOLD, "Der Körper ist zur Kamera gedreht, die Figur zeigt das nur über den oberen Arm.", "Belastet ist vor allem die untere Rumpfseite."],
  },
  {
    id: "dead-bug", view: "side", muscles: ["core"], shownWith: "Körpergewicht",
    rig: {
      scale: 0.9,
      start: { hip: [206, 262], torso: 180, head: 180, leg: { upper: -88, lower: 0 }, foot: -80, farLeg: { upper: -84, lower: 0, foot: -80 }, arm: { upper: -88, lower: -88 }, farArm: { upper: -84, lower: -84 } },
      end: { leg: { upper: -14, lower: -8 }, farArm: { upper: -160, lower: -164 } },
      ghostFar: true,
    },
    description: "Eine Figur in Rückenlage streckt ein Bein und den gegenüberliegenden Arm kontrolliert aus.",
    cues: ["Unterer Rücken bleibt am Boden", "Arm und Gegenbein gleichzeitig strecken", "Nur so weit strecken, wie der Rücken liegen bleibt"],
    openPoints: ["Gezeigt wird eine Seite, der Wechsel ist nicht animiert.", "Das Ausstrecken ist hier die Bewegung zur Zielposition."],
  },
  {
    id: "cable-crunch", view: "side", muscles: ["core"], shownWith: "Kabelzug mit Seil, kniend",
    rig: {
      scale: 0.9,
      start: { knee: [178, 264], leg: { upper: 78, lower: 180 }, foot: 170, torso: -76, curl: 6, arm: { target: ["head", 14, 6] } },
      end: { torso: -58, curl: 62 },
      behind: [["line", [330, 14], [330, 282], 5], ["line", [262, 16], [330, 16], 5], ["cable", [262, 20], ["hand"]]],
      front: [["bar", ["hand"], 6]],
    },
    description: "Eine kniende Figur rollt den Rumpf gegen den Kabelzug nach vorn ein.",
    cues: ["Hüfte bleibt möglichst ruhig", "Rippen Richtung Becken einrollen", "Hände bleiben am Kopf, nicht mit den Armen ziehen"],
    openPoints: ["Die Krümmung der Wirbelsäule ist auf ein Gelenk in der Rumpfmitte vereinfacht."],
  },
  {
    id: "hanging-knee-raise", view: "side", muscles: ["core", "hip_flexors"], shownWith: "Klimmzugstange",
    rig: {
      scale: 0.72,
      start: { shoulder: [196, 102], torso: -90, leg: { upper: 88, lower: 126 }, foot: 40, arm: { target: [202, 28] } },
      end: { torso: -100, leg: { upper: -22, lower: 96 }, foot: 20 },
      behind: [["line", [310, 14], [310, 282], 5], ["line", [202, 14], [310, 14], 5], ["line", [202, 14], [202, 26], 4]],
      front: [["bar", [202, 27], 7]],
    },
    description: "Eine an der Stange hängende Figur hebt die gebeugten Knie zum Oberkörper.",
    cues: ["Schultern aktiv halten, nicht durchhängen", "Becken am Ende leicht einrollen", "Ohne Schwung, langsam absenken"],
    openPoints: ["Das Einrollen des Beckens ist nur angedeutet."],
  },
  {
    id: "pallof-press", view: "top", muscles: ["core"], shownWith: "Kabelzug, Ansicht von oben",
    rig: {
      scale: 0.95,
      start: { center: [180, 206], arm: { target: [180, 164] } },
      end: { arm: { target: [180, 114] } },
      behind: [["line", [384, 130], [384, 206], 9], ["cable", [376, 166], ["handR"]]],
      front: [["bar", ["handR"], 7]],
    },
    description: "Von oben gesehen streckt eine seitlich zum Kabel stehende Figur den Griff vor der Brust aus.",
    cues: ["Becken und Schultern bleiben nach vorn gerichtet", "Arme langsam strecken und zurückführen", "Dem seitlichen Zug widerstehen"],
    openPoints: ["Der Rumpf hält nur dagegen. Die Markierung in der Ansicht von oben ist vereinfacht."],
  },
  {
    id: "cable-woodchop", view: "front", muscles: ["core"], shownWith: "Kabelzug von oben, Ansicht von vorn",
    rig: {
      start: { center: [180, 153], leg: { upper: 80, lower: 92 }, arm: { target: [234, 58] }, armR: { target: [234, 58] }, armL: { target: [234, 58], bend: 1 } },
      end: { armR: { target: [152, 146] }, armL: { target: [152, 146], bend: 1 } },
      behind: [["line", [350, 14], [350, 282], 5], ["cable", [342, 26], ["handR"]]],
      front: [["bar", ["handR"], 7]],
    },
    description: "Von vorn gesehen zieht eine Figur den Kabelgriff diagonal von oben zur gegenüberliegenden Hüfte.",
    cues: ["Bewegung aus dem Rumpf führen", "Arme fast gestreckt lassen", "Langsam gegen den Zug zurückdrehen"],
    openPoints: ["Die Drehung von Rumpf und Hüfte ist in der flachen Darstellung nicht sichtbar. Vor der Freigabe prüfen, ob die Ansicht ausreicht."],
  },
  {
    id: "farmer-carry", voiceCues: "static", view: "side", muscles: ["forearms", "core"], shownWith: "Kurzhanteln",
    rig: {
      start: { hip: [196, 158], ankle: [226, 272], foot: -8, torso: -88, arm: HANG, farLeg: { target: [160, 266], foot: 40 } },
      end: { ankle: [160, 266], foot: 40, farLeg: { target: [226, 272], foot: -8 } },
      front: [["dumbbell", ["hand", 0, 3], 0]],
    },
    description: "Eine aufrechte Figur geht mit schweren Gewichten in beiden Händen.",
    cues: ["Aufrecht gehen, Schultern unten halten", "Kurze, gleichmäßige Schritte", "Gewichte ruhig neben dem Körper tragen"],
    openPoints: ["Gezeigt wird ein Schrittwechsel auf der Stelle. Eine Tempoführung nach Wiederholungen passt zu dieser Übung nicht."],
  },
];
