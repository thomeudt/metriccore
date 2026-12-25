import { expect, it } from "vitest";
import { macroStatus } from "./macros.js";

it("bewertet Makros gegen den Zielbereich aus dem Plan", () => {
  expect(macroStatus("C", 200, [160, 240])).toBe("im Ziel");
  expect(macroStatus("C", 250, [160, 240])).toBe("knapp daneben");
  expect(macroStatus("C", 300, [160, 240])).toBe("zu viel");
  expect(macroStatus("C", 100, [160, 240])).toBe("zu wenig");
  expect(macroStatus("P", 220, [160, 180])).toBe("im Ziel");
});
