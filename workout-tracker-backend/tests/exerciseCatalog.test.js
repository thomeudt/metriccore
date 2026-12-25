const { catalog, validateCatalog } = require("../catalog/validate");

describe("exercise catalog", () => {
  test("includes leg press calf raises as a distinct calf exercise", () => {
    const calfRaise = catalog.exercises.find((exercise) => exercise.id === "leg-press-calf-raise");
    const legPress = catalog.exercises.find((exercise) => exercise.id === "leg-press");
    expect(calfRaise).toMatchObject({
      name: { de: "Wadenheben an der Beinpresse", en: "Leg Press Calf Raise" },
      primary_muscles: ["calves"],
      equipment: ["machine"],
    });
    expect(calfRaise.aliases).toContain("Leg Press Calves");
    expect(legPress.primary_muscles).not.toContain("calves");
  });

  test("represents the requested lower- and upper-body exercises and their specific variants", () => {
    const definitions = new Map(catalog.exercises.map((exercise) => [exercise.id, exercise]));
    for (const id of [
      "leg-press", "leg-extension", "lying-leg-curl", "romanian-deadlift",
      "hip-adduction", "leg-press-calf-raise", "seated-calf-raise",
      "lat-pulldown", "chest-supported-row", "incline-machine-chest-press",
      "lateral-raise", "reverse-fly", "incline-dumbbell-curl",
      "triceps-pushdown", "straight-arm-pulldown",
    ]) expect(definitions.has(id)).toBe(true);

    for (const [id, variantId, name] of [
      ["romanian-deadlift", "dumbbell", "DB Romanian Deadlift"],
      ["lat-pulldown", "neutral-grip", "Latzug neutral"],
      ["lateral-raise", "dumbbell", "Seitheben mit Kurzhanteln"],
      ["reverse-fly", "reverse-pec-deck", "Reverse Pec Deck"],
      ["triceps-pushdown", "rope", "Rope Pushdown"],
    ]) {
      const variant = definitions.get(id).variants.find((item) => item.id === variantId);
      expect([variant.name.de, variant.name.en, ...variant.aliases]).toContain(name);
    }
    expect(definitions.get("leg-press-calf-raise").muscle_focus).toContain("gastrocnemius");
    expect(definitions.get("seated-calf-raise").muscle_focus).toContain("soleus");
    expect(definitions.get("lateral-raise").muscle_focus).toContain("lateral_deltoid");
    expect(definitions.get("reverse-fly").muscle_focus).toContain("posterior_deltoid");
  });

  test("rejects ambiguous names and missing previously published IDs", () => {
    const copy = structuredClone(catalog);
    copy.exercises[1].aliases.push(copy.exercises[0].name.de);
    expect(() => validateCatalog(copy)).toThrow(/Ambiguous catalog name/);
    copy.exercises[1].aliases.pop();
    copy.exercises = copy.exercises.filter((exercise) => exercise.id !== "leg-press-calf-raise");
    expect(() => validateCatalog(copy)).toThrow(/Previously published exercise ID is missing/);
  });

  test("rejects ambiguous variant names and removal of published variants", () => {
    const copy = structuredClone(catalog);
    const pulldown = copy.exercises.find((exercise) => exercise.id === "lat-pulldown");
    pulldown.variants[0].aliases.push(copy.exercises[0].name.de);
    expect(() => validateCatalog(copy)).toThrow(/Ambiguous catalog name/);
    pulldown.variants[0].aliases.pop();
    pulldown.variants = [];
    expect(() => validateCatalog(copy)).toThrow(/Previously published variant ID is missing/);
  });

  test("references an existing movement for every exercise and variant", () => {
    for (const exercise of catalog.exercises) {
      for (const entry of [exercise, ...(exercise.variants ?? [])]) expect(entry.visualization_id).toEqual(expect.any(String));
    }
    const copy = structuredClone(catalog);
    copy.exercises.find((exercise) => exercise.variants).variants[0].visualization_id = "does-not-exist";
    expect(() => validateCatalog(copy)).toThrow(/Unknown movement visualization: does-not-exist/);
  });
});
