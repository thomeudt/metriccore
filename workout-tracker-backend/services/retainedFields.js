const { isDeepStrictEqual } = require("node:util");

function conflict() {
  const error = new Error("Existing structured fields must be retained; use null to clear a field explicitly.");
  error.status = 409;
  throw error;
}

function assertRetainedFields(previous, next) {
  if (!previous || typeof previous !== "object" || next === null) return;
  if (Array.isArray(previous)) {
    if (!isDeepStrictEqual(previous, next)) conflict();
    return;
  }
  if (!next || typeof next !== "object" || Array.isArray(next)) conflict();
  for (const key of Object.keys(previous)) {
    if (!Object.hasOwn(next, key)) conflict();
    assertRetainedFields(previous[key], next[key]);
  }
}

function assertPatchArraysPreserved(previous, changes) {
  if (!previous || typeof previous !== "object" || !changes || typeof changes !== "object" ||
      Array.isArray(changes)) return;
  for (const [key, next] of Object.entries(changes)) {
    const old = previous[key];
    if (Array.isArray(old) && next !== null && !isDeepStrictEqual(old, next)) conflict();
    if (old && typeof old === "object" && !Array.isArray(old) &&
        next !== null && (typeof next !== "object" || Array.isArray(next))) conflict();
    assertPatchArraysPreserved(old, next);
  }
}

module.exports = { assertRetainedFields, assertPatchArraysPreserved };
