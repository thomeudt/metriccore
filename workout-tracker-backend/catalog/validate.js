const Ajv = require("ajv");
const schema = require("./exercises.schema.json");
const catalog = require("./exercises.json");
const stableIds = require("./stable-ids.json");
const stableVariants = require("./stable-variants.json");
const movementIndex = require("../../daily-tracker/src/movement/exercise-index.json");

const validateSchema = new Ajv({ allErrors: true }).compile(schema);
const focusGroups = { gastrocnemius: "calves", soleus: "calves", lateral_deltoid: "shoulders", posterior_deltoid: "shoulders" };

function normalizeName(name) {
  return name.trim().toLocaleLowerCase("de").replace(/\s+/g, " ");
}

function validateCatalog(value, { requiredIds = stableIds, requiredVariants = stableVariants, movements = movementIndex } = {}) {
  if (!validateSchema(value)) {
    throw new Error(`Invalid exercise catalog: ${JSON.stringify(validateSchema.errors)}`);
  }
  const ids = new Set();
  const variantIds = new Set();
  const names = new Map();
  const movementIds = new Set(movements.map((item) => item.id));
  function registerNames(owner, values) {
    for (const name of values) {
      const key = normalizeName(name);
      if (names.has(key) && names.get(key) !== owner) {
        throw new Error(`Ambiguous catalog name "${name}": ${names.get(key)} and ${owner}`);
      }
      names.set(key, owner);
    }
  }
  for (const exercise of value.exercises) {
    if (ids.has(exercise.id)) throw new Error(`Duplicate exercise ID: ${exercise.id}`);
    ids.add(exercise.id);
    registerNames(exercise.id, [exercise.name.de, exercise.name.en, ...exercise.aliases]);
    const variants = new Set();
    for (const variant of exercise.variants ?? []) {
      if (variants.has(variant.id)) throw new Error(`Duplicate variant ID: ${exercise.id}/${variant.id}`);
      variants.add(variant.id);
      const variantId = `${exercise.id}/${variant.id}`;
      variantIds.add(variantId);
      registerNames(variantId, [variant.name.de, variant.name.en, ...variant.aliases]);
    }
    for (const { visualization_id: movementId } of [exercise, ...(exercise.variants ?? [])]) {
      if (movementId && !movementIds.has(movementId)) throw new Error(`Unknown movement visualization: ${movementId}`);
    }
    if (exercise.primary_muscles.some((muscle) => exercise.secondary_muscles.includes(muscle))) {
      throw new Error(`Muscle occurs as both primary and secondary: ${exercise.id}`);
    }
    for (const focus of exercise.muscle_focus ?? []) {
      if (![...exercise.primary_muscles, ...exercise.secondary_muscles].includes(focusGroups[focus])) {
        throw new Error(`Muscle focus lacks its muscle group: ${exercise.id}/${focus}`);
      }
    }
  }
  for (const id of requiredIds) {
    if (!ids.has(id)) throw new Error(`Previously published exercise ID is missing: ${id}`);
  }
  for (const id of requiredVariants) {
    if (!variantIds.has(id)) throw new Error(`Previously published variant ID is missing: ${id}`);
  }
  return value;
}

module.exports = { catalog: validateCatalog(catalog), validateCatalog, normalizeName };
