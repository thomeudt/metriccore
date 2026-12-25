const { isDeepStrictEqual } = require("node:util");

function failure(status = 409) {
  const error = new Error(status === 400 ? "New unknown plan fields are not supported."
    : "Unknown historical plan fields must be retained unchanged.");
  error.status = status;
  if (status === 409) error.code = "PLAN_UNKNOWN_FIELDS";
  throw error;
}

function containsUnknown(value, schema) {
  if (Array.isArray(value)) return value.some((entry) => containsUnknown(entry, schema?.items));
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, item]) =>
    !Object.hasOwn(schema?.properties ?? {}, key) || containsUnknown(item, schema.properties[key]));
}

function assertPlanUnknownFields(previous, next, schema) {
  if (Array.isArray(next)) {
    if (Array.isArray(previous)) {
      for (let index = 0; index < previous.length; index++) {
        if (containsUnknown(previous[index], schema?.items) &&
            !isDeepStrictEqual(previous[index], next[index])) failure();
      }
    }
    next.forEach((value, index) => assertPlanUnknownFields(previous?.[index], value, schema?.items));
    return;
  }
  if (!next || typeof next !== "object") {
    if (containsUnknown(previous, schema)) failure();
    return;
  }
  const properties = schema?.properties ?? {};
  const old = previous && typeof previous === "object" && !Array.isArray(previous) ? previous : {};
  for (const [key, value] of Object.entries(old)) {
    if (!Object.hasOwn(properties, key)) {
      if (!Object.hasOwn(next, key) || !isDeepStrictEqual(value, next[key])) failure();
    } else if (!Object.hasOwn(next, key) && containsUnknown(value, properties[key])) {
      failure();
    }
  }
  for (const [key, value] of Object.entries(next)) {
    if (!Object.hasOwn(properties, key)) {
      if (!Object.hasOwn(old, key)) failure(400);
      if (!isDeepStrictEqual(old[key], value)) failure();
    } else {
      assertPlanUnknownFields(old[key], value, properties[key]);
    }
  }
}

function applyTargetOperations(previous, next, operations) {
  const invalid = () => {
    const error = new Error("Invalid daily plan target operations.");
    error.status = 400;
    throw error;
  };
  if (!Array.isArray(operations) || !operations.length || operations.length > 1000 ||
      !Array.isArray(previous?.gym?.targets) || !Array.isArray(next?.gym?.targets)) invalid();
  const fields = ["exercise", "sets", "load", "RIR", "tempo"];
  const targets = previous.gym.targets.map((target) => {
    if (!target || typeof target !== "object" || Array.isArray(target)) invalid();
    return { ...target };
  });
  for (const operation of operations) {
    if (!operation || typeof operation !== "object" || Array.isArray(operation) ||
        !Number.isSafeInteger(operation.index) || operation.index < 0) invalid();
    const keys = operation.op === "update" ? ["op", "index", "changes"]
      : operation.op === "insert" ? ["op", "index", "target"]
      : operation.op === "move" ? ["op", "index", "to"] : ["op", "index"];
    if (!["update", "insert", "move", "remove"].includes(operation.op) ||
        Object.keys(operation).some((key) => !keys.includes(key))) invalid();
    if (operation.op === "insert") {
      const target = operation.target;
      if (operation.index > targets.length || !target || typeof target !== "object" ||
          Array.isArray(target) || Object.keys(target).length !== fields.length ||
          fields.some((field) => typeof target[field] !== "string") ||
          Object.keys(target).some((field) => !fields.includes(field))) invalid();
      targets.splice(operation.index, 0, target);
    } else {
      if (operation.index >= targets.length) invalid();
      if (operation.op === "remove") targets.splice(operation.index, 1);
      else if (operation.op === "move") {
        if (!Number.isSafeInteger(operation.to) || operation.to < 0 || operation.to >= targets.length) invalid();
        targets.splice(operation.to, 0, targets.splice(operation.index, 1)[0]);
      } else {
        const changes = operation.changes;
        if (!changes || typeof changes !== "object" || Array.isArray(changes) || !Object.keys(changes).length ||
            Object.entries(changes).some(([field, value]) => !fields.includes(field) || typeof value !== "string")) invalid();
        Object.assign(targets[operation.index], changes);
      }
    }
  }
  if (!isDeepStrictEqual(targets, next.gym.targets)) invalid();
  return { ...previous, gym: { ...previous.gym, targets } };
}

module.exports = { assertPlanUnknownFields, applyTargetOperations };
