const { createHash, randomUUID } = require("node:crypto");
const { catalog, normalizeName } = require("../catalog/validate");
const { all, run, transaction, ensureDailyPlanRevisions } = require("./dailyPlanStore");
const { ensureActualRevisions } = require("./actualRevisions");
const { getUserPlanVariantReadOnly } = require("../config/plans");
const { assertLegacyReadable } = require("./legacyCompatibility");

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const digest = (value) => createHash("sha256").update(value).digest("hex");
const definitions = new Map(catalog.exercises.map((exercise) => [exercise.id, exercise]));

function failure(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function initialize(db) {
  return transaction(db, async (conn) => {
    await run(conn, `CREATE TABLE IF NOT EXISTS personal_exercises (
      user_id TEXT NOT NULL, id TEXT NOT NULL, name TEXT, exercise_id TEXT, variant_id TEXT,
      equipment_settings TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      PRIMARY KEY (user_id, id)
    )`);
    await run(conn, `CREATE TABLE IF NOT EXISTS exercise_occurrence_mappings (
      user_id TEXT NOT NULL, source TEXT NOT NULL, record_id TEXT NOT NULL,
      source_version TEXT NOT NULL, location TEXT NOT NULL, personal_id TEXT NOT NULL,
      PRIMARY KEY (user_id, source, record_id, source_version, location)
    )`);
    await run(conn, `CREATE TABLE IF NOT EXISTS exercise_coverage_reviews (
      user_id TEXT NOT NULL, source TEXT NOT NULL, record_id TEXT NOT NULL,
      source_version TEXT NOT NULL, location TEXT NOT NULL, reason TEXT NOT NULL, spans TEXT NOT NULL,
      PRIMARY KEY (user_id, source, record_id, source_version, location, reason)
    )`);
    await run(conn, "CREATE TABLE IF NOT EXISTS exercise_source_revision_migrations (source TEXT PRIMARY KEY)");
    const tables = new Set((await all(conn, "SELECT name FROM sqlite_master WHERE type = 'table'")).map((row) => row.name));
    if (tables.has("actuals")) await ensureActualRevisions(conn);
    if (tables.has("daily_plans")) await ensureDailyPlanRevisions(conn);
    for (const [source, query] of [
      ["actuals", "SELECT user_id, CAST(id AS TEXT) AS record_id, date, data, mutation_revision AS revision FROM actuals"],
      ["daily_plans", "SELECT user_id, date AS record_id, date, data, revision FROM daily_plans"],
    ]) {
      if (!tables.has(source) || (await all(conn, "SELECT 1 FROM exercise_source_revision_migrations WHERE source = ?", [source])).length) continue;
      for (const row of await all(conn, query)) {
        const oldVersion = digest(JSON.stringify([row.record_id, row.date, row.data]));
        const newVersion = digest(JSON.stringify([row.record_id, row.date, row.data, row.revision]));
        for (const table of ["exercise_occurrence_mappings", "exercise_coverage_reviews"]) {
          await run(conn, `UPDATE ${table} SET source_version = ?
            WHERE user_id = ? AND source = ? AND record_id = ? AND source_version = ?`,
          [newVersion, row.user_id, source, row.record_id, oldVersion]);
        }
      }
      await run(conn, "INSERT INTO exercise_source_revision_migrations (source) VALUES (?)", [source]);
    }
  });
}

function personalValue(input, previous = null) {
  if (!isObject(input) || Object.keys(input).some((key) =>
    !["name", "exercise_id", "variant_id", "equipment_settings", "notes", "revision"].includes(key))) {
    throw failure(400, "Invalid personal exercise fields.");
  }
  const value = {};
  for (const key of ["name", "exercise_id", "variant_id", "equipment_settings", "notes"]) {
    const item = input[key] === undefined ? previous?.[key] ?? (["equipment_settings", "notes"].includes(key) ? "" : null) : input[key];
    if (item !== null && (typeof item !== "string" || item.length > (key === "notes" ? 4000 : 500))) {
      throw failure(400, `Invalid ${key}.`);
    }
    value[key] = typeof item === "string" ? item.trim() || null : null;
  }
  if (!value.name || value.name.length > 200) throw failure(400, "A personal exercise name is required.");
  value.equipment_settings ??= "";
  value.notes ??= "";
  if (value.exercise_id && !definitions.has(value.exercise_id)) throw failure(400, "Unknown exercise definition.");
  if (value.variant_id && !definitions.get(value.exercise_id)?.variants?.some((variant) => variant.id === value.variant_id)) {
    throw failure(400, "Unknown exercise variant.");
  }
  return value;
}

async function listPersonal(db, userId) {
  return all(db, `SELECT id, name, exercise_id, variant_id, equipment_settings, notes, revision, created_at, updated_at
    FROM personal_exercises WHERE user_id = ? ORDER BY name COLLATE NOCASE, id`, [userId]);
}

async function createPersonal(db, userId, input) {
  const value = personalValue(input);
  const id = randomUUID();
  return transaction(db, async (conn) => {
    await run(conn, `INSERT INTO personal_exercises (user_id, id, name, exercise_id, variant_id, equipment_settings, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [userId, id, value.name, value.exercise_id, value.variant_id, value.equipment_settings, value.notes]);
    return (await all(conn, "SELECT id, name, exercise_id, variant_id, equipment_settings, notes, revision, created_at, updated_at FROM personal_exercises WHERE user_id = ? AND id = ?", [userId, id]))[0];
  });
}

async function updatePersonal(db, userId, id, input) {
  if (!Number.isSafeInteger(input?.revision) || input.revision < 1) throw failure(400, "A revision is required.");
  return transaction(db, async (conn) => {
    const [previous] = await all(conn, "SELECT * FROM personal_exercises WHERE user_id = ? AND id = ?", [userId, id]);
    if (!previous) throw failure(404, "Personal exercise not found.");
    const value = personalValue(input, previous);
    const result = await run(conn, `UPDATE personal_exercises SET name = ?, exercise_id = ?, variant_id = ?,
      equipment_settings = ?, notes = ?, revision = revision + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE user_id = ? AND id = ? AND revision = ?`,
    [value.name, value.exercise_id, value.variant_id, value.equipment_settings, value.notes, userId, id, input.revision]);
    if (!result.changes) throw failure(409, "Personal exercise changed; reload it before saving.");
    return (await all(conn, "SELECT id, name, exercise_id, variant_id, equipment_settings, notes, revision, created_at, updated_at FROM personal_exercises WHERE user_id = ? AND id = ?", [userId, id]))[0];
  });
}

function candidates(name) {
  if (!name) return [];
  const normalized = normalizeName(name);
  return catalog.exercises.flatMap((exercise) => [exercise, ...(exercise.variants ?? [])]
    .filter((entry) => [entry.name.de, entry.name.en, ...entry.aliases].some((alias) => normalizeName(alias) === normalized))
    .map((entry) => ({ exercise_id: exercise.id, variant_id: entry === exercise ? null : entry.id })));
}

function pointer(path) {
  return "/" + path.map((part) => String(part).replace(/~/g, "~0").replace(/\//g, "~1")).join("/");
}

const reviewKey = (item) => JSON.stringify([item.source, item.record_id, item.source_version, item.location, item.reason]);

function inspectRecord(record, occurrences, blockers, reviews) {
  const { source, record_id: recordId, source_version: sourceVersion } = record;
  let value;
  try { value = JSON.parse(record.data); }
  catch {
    blockers.push({ source, record_id: recordId, location: "", reason: "invalid_json" });
    return;
  }
  if (!isObject(value)) {
    blockers.push({ source, record_id: recordId, location: "", reason: "invalid_record" });
    return;
  }
  const occurrence = (location, raw, ambiguous = false, recordedPersonalId = null) => {
    const name = typeof raw === "string" && raw.trim() ? raw : null;
    occurrences.push({ source, record_id: recordId, source_version: sourceVersion, date: record.date, location,
      original_name: name, raw_value: raw === undefined ? null : raw,
      candidates: ambiguous ? [] : candidates(name), personal_id: null, recorded_personal_id: recordedPersonalId });
  };
  const reviewText = (location, raw, reason) => {
    const item = { source, record_id: recordId, source_version: sourceVersion, location, reason };
    const review = reviews.get(reviewKey(item));
    if (!review) {
      blockers.push({ ...item, raw_value: raw, reviewable: true });
      return false;
    }
    for (const [start, end] of review) occurrence(`${location}#${start}:${end}`, raw.slice(start, end));
    return true;
  };
  const add = (path, raw, recordedPersonalId = null) => {
    const location = pointer(path);
    const name = typeof raw === "string" && raw.trim() ? raw : null;
    if (raw !== undefined && raw !== null && typeof raw !== "string") {
      blockers.push({ source, record_id: recordId, source_version: sourceVersion, location, reason: "invalid_exercise_name" });
    }
    const ambiguous = name !== null && /\s(?:oder|or)\s|[;/]/i.test(name);
    if (ambiguous && reviewText(location, raw, "ambiguous_exercise_text")) return;
    occurrence(location, raw, ambiguous, recordedPersonalId);
  };
  const reviewUnknown = (node, path) => {
    if (typeof node === "string" && node.trim()) {
      reviewText(pointer(path), node, "unstructured_training_notes");
    } else if (node && typeof node === "object") {
      for (const [key, nested] of Object.entries(node)) reviewUnknown(nested, [...path, key]);
    }
  };
  if (source === "actuals" || source === "daily_plans") {
    const rootNotes = source === "actuals" ? "notes" : "plan_notes";
    if (value[rootNotes] != null && typeof value[rootNotes] !== "string") {
      blockers.push({ source, record_id: recordId, location: `/${rootNotes}`, reason: "invalid_training_notes" });
    } else if (value[rootNotes]?.trim()) {
      reviewText(`/${rootNotes}`, value[rootNotes], "unstructured_training_notes");
    }
    if (value.gym === undefined || value.gym === null) return;
    if (!isObject(value.gym)) {
      blockers.push({ source, record_id: recordId, location: "/gym", reason: "invalid_gym" });
      return;
    }
    const field = source === "actuals" ? "sets" : "targets";
    const entries = value.gym[field];
    for (const key of ["notes", "pump_notes"]) {
      if (value.gym[key] != null && typeof value.gym[key] !== "string") {
        blockers.push({ source, record_id: recordId, location: `/gym/${key}`, reason: "invalid_training_notes" });
      } else if (value.gym[key]?.trim()) {
        reviewText(`/gym/${key}`, value.gym[key], "unstructured_training_notes");
      }
    }
    const knownGym = new Set([field, "notes", "pump_notes", "planned", "done", "start_time", "session_type", "feels"]);
    for (const [key, nested] of Object.entries(value.gym)) {
      if (!knownGym.has(key)) reviewUnknown(nested, ["gym", key]);
    }
    if (entries === undefined) return;
    if (!Array.isArray(entries)) {
      blockers.push({ source, record_id: recordId, location: `/gym/${field}`, reason: "invalid_exercise_list" });
      return;
    }
    entries.forEach((entry, index) => {
      if (!isObject(entry)) blockers.push({ source, record_id: recordId, location: `/gym/${field}/${index}`, reason: "invalid_exercise_entry" });
      const personalId = isObject(entry) ? entry.personal_exercise_id : null;
      if (personalId != null && (typeof personalId !== "string" || !personalId.trim())) {
        blockers.push({ source, record_id: recordId, location: `/gym/${field}/${index}/personal_exercise_id`, reason: "invalid_personal_reference" });
      }
      add(["gym", field, index, "exercise"], isObject(entry) ? entry.exercise : undefined,
        typeof personalId === "string" && personalId.trim() ? personalId : null);
      if (typeof entry?.notes === "string" && entry.notes.trim()) {
        reviewText(`/gym/${field}/${index}/notes`, entry.notes, "unstructured_training_notes");
      } else if (entry?.notes != null && typeof entry.notes !== "string") {
        blockers.push({ source, record_id: recordId, location: `/gym/${field}/${index}/notes`, reason: "invalid_training_notes" });
      }
      if (isObject(entry)) {
        const knownEntry = new Set(["exercise", "sets", "load", "RIR", "tempo", "notes", "reps", "planned_reps",
          "planned_load", "exercise_id", "variant_id", "personal_exercise_id"]);
        for (const [key, nested] of Object.entries(entry)) {
          if (!knownEntry.has(key)) reviewUnknown(nested, ["gym", field, index, key]);
        }
      }
    });
    return;
  }
  if (!isObject(value.data)) {
    blockers.push({ source, record_id: recordId, location: "/data", reason: "invalid_masterplan_data" });
    return;
  }
  if (typeof value.data.strategy === "string" && value.data.strategy.trim()) {
    reviewText("/data/strategy", value.data.strategy, "unstructured_masterplan_prose");
  } else if (value.data.strategy != null && typeof value.data.strategy !== "string") {
    blockers.push({ source, record_id: recordId, location: "/data/strategy", reason: "invalid_masterplan_prose" });
  }
  function walk(node, path, inStrength = false) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach((entry, index) => walk(entry, [...path, index], inStrength));
      return;
    }
    for (const [key, nested] of Object.entries(node)) {
      const current = [...path, key];
      const strength = inStrength || key === "gym_session_templates" || (key === "strength" && path.at(-1) === "session_templates");
      if (key === "exercise") {
        add(current, nested);
      } else if (["main_movements", "accessory", "exercises"].includes(key)) {
        if (!Array.isArray(nested)) {
          blockers.push({ source, record_id: recordId, location: pointer(current), reason: "invalid_exercise_list" });
        } else nested.forEach((entry, index) => {
          if (typeof entry === "string" || entry === null) add([...current, index], entry);
          else if (isObject(entry)) {
            if (!Object.hasOwn(entry, "exercise")) blockers.push({ source, record_id: recordId, location: pointer([...current, index]), reason: "unrecognized_exercise_entry" });
            walk(entry, [...current, index], true);
          } else {
            blockers.push({ source, record_id: recordId, location: pointer([...current, index]), reason: "invalid_exercise_entry" });
          }
        });
      } else if (strength && Array.isArray(nested)) {
        nested.forEach((entry, index) => {
          if (typeof entry === "string" && entry.trim()) reviewText(pointer([...current, index]), entry, "unstructured_template_prose");
          else walk(entry, [...current, index], strength);
        });
      } else if (strength && typeof nested === "string" && nested.trim()) {
        reviewText(pointer(current), nested, "unstructured_template_prose");
      } else walk(nested, current, strength);
    }
  }
  walk(value.data, ["data"]);
}

async function inventory(conn, userId) {
  await assertLegacyReadable(conn, userId, ["plan", "actual"], null, null);
  const tables = new Set((await all(conn, "SELECT name FROM sqlite_master WHERE type = 'table'")).map((row) => row.name));
  const records = [], blockers = [];
  const unavailable = [];
  for (const [source, query] of [
    ["actuals", "SELECT CAST(id AS TEXT) AS record_id, date, data, mutation_revision AS revision FROM actuals WHERE user_id = ? ORDER BY id"],
    ["daily_plans", "SELECT date AS record_id, date, data, revision FROM daily_plans WHERE user_id = ? ORDER BY date"],
    ["masterplan_versions", "SELECT plan_id, version, NULL AS date, snapshot AS data FROM masterplan_versions WHERE user_id = ? ORDER BY plan_id, version"],
  ]) {
    if (!tables.has(source)) { unavailable.push(source); continue; }
    for (const row of await all(conn, query, [userId])) {
      const recordId = source === "masterplan_versions" ? JSON.stringify([row.plan_id, row.version]) : row.record_id;
      const sourceVersion = source === "actuals" || source === "daily_plans"
        ? [recordId, row.date, row.data, row.revision] : [recordId, row.date, row.data];
      records.push({ source, record_id: recordId, date: row.date, data: row.data,
        source_version: digest(JSON.stringify(sourceVersion)) });
    }
  }
  try {
    const active = await getUserPlanVariantReadOnly(conn, userId);
    if (active && active.version === null && typeof active.id === "string" && active.id) {
      const data = JSON.stringify(active);
      records.push({ source: "active_template", record_id: active.id, date: null, data,
        source_version: digest(JSON.stringify([active.id, null, data])) });
    } else if (!active || (active.version === null && !active.id)) {
      blockers.push({ source: "active_template", record_id: null, location: "", reason: "active_template_unavailable" });
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    blockers.push({ source: "active_template", record_id: null, location: "", reason: "invalid_active_masterplan" });
  }
  const reviewRows = await all(conn, `SELECT source, record_id, source_version, location, reason, spans
    FROM exercise_coverage_reviews WHERE user_id = ? ORDER BY source, record_id, source_version, location, reason`, [userId]);
  const reviews = new Map(reviewRows.map((row) => [reviewKey(row), JSON.parse(row.spans)]));
  const occurrences = [];
  for (const record of records) inspectRecord(record, occurrences, blockers, reviews);
  const byDate = new Map();
  for (const record of records.filter((row) => row.source === "actuals")) {
    byDate.set(record.date, [...(byDate.get(record.date) ?? []), record.record_id]);
  }
  const duplicate_dates = [...byDate].filter(([, ids]) => ids.length > 1).map(([date, ids]) => ({ date, ids }));
  const mappings = await all(conn, `SELECT m.source, m.record_id, m.source_version, m.location, m.personal_id, p.exercise_id, p.variant_id
    FROM exercise_occurrence_mappings m JOIN personal_exercises p ON p.user_id = m.user_id AND p.id = m.personal_id
    WHERE m.user_id = ?`, [userId]);
  const key = (item) => JSON.stringify([item.source, item.record_id, item.source_version, item.location]);
  const mapped = new Map(mappings.map((mapping) => [key(mapping), mapping]));
  const personal = new Map((await listPersonal(conn, userId)).map((item) => [item.id, item]));
  const nameGroups = new Map();
  for (const occurrence of occurrences) {
    const recorded = occurrence.recorded_personal_id && personal.get(occurrence.recorded_personal_id);
    if (occurrence.recorded_personal_id && !recorded) {
      blockers.push({ source: occurrence.source, record_id: occurrence.record_id, source_version: occurrence.source_version,
        location: occurrence.location, reason: "invalid_personal_reference" });
    }
    const mapping = mapped.get(key(occurrence)) ?? recorded;
    occurrence.personal_id = mapping?.personal_id ?? recorded?.id ?? null;
    occurrence.classification = mapping?.exercise_id
      ? { exercise_id: mapping.exercise_id, variant_id: mapping.variant_id }
      : null;
    if (occurrence.original_name) {
      const name = normalizeName(occurrence.original_name);
      const group = nameGroups.get(name) ?? { name: occurrence.original_name, count: 0, personal_ids: new Set() };
      group.count++;
      if (occurrence.personal_id) group.personal_ids.add(occurrence.personal_id);
      nameGroups.set(name, group);
    }
  }
  const possible_duplicates = [...nameGroups.values()].filter((item) => item.count > 1)
    .map((item) => ({ ...item, personal_ids: [...item.personal_ids] }));
  const coverage = occurrences.filter((item) => item.personal_id !== null).length;
  return {
    fingerprint: digest(JSON.stringify([unavailable, blockers, reviewRows, records.map(({ source, record_id, source_version }) => [source, record_id, source_version])])),
    sources: Object.fromEntries(["actuals", "daily_plans", "masterplan_versions", "active_template"].map((source) => [source, {
      available: !unavailable.includes(source), records: records.filter((item) => item.source === source).length,
    }])),
    occurrences, blockers, duplicate_dates, possible_duplicates,
    coverage: { mapped: coverage, total: occurrences.length,
      complete: unavailable.length === 0 && blockers.length === 0 && coverage === occurrences.length },
  };
}

async function reconcile(db, userId, fingerprint) {
  if (typeof fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(fingerprint)) throw failure(400, "An inventory fingerprint is required.");
  return transaction(db, async (conn) => {
    const report = await inventory(conn, userId);
    if (report.fingerprint !== fingerprint) throw failure(409, "Source records changed; reload the inventory.");
    for (const item of report.occurrences.filter((occurrence) => occurrence.personal_id === null)) {
      const id = randomUUID();
      await run(conn, "INSERT INTO personal_exercises (user_id, id, name) VALUES (?, ?, ?)", [userId, id, item.original_name]);
      await run(conn, `INSERT INTO exercise_occurrence_mappings
        (user_id, source, record_id, source_version, location, personal_id) VALUES (?, ?, ?, ?, ?, ?)`,
      [userId, item.source, item.record_id, item.source_version, item.location, id]);
    }
    return inventory(conn, userId);
  });
}

async function assign(db, userId, input) {
  if (!isObject(input) || Object.keys(input).some((key) =>
    !["fingerprint", "source", "record_id", "source_version", "location", "personal_id"].includes(key)) ||
    !["fingerprint", "source", "record_id", "source_version", "location", "personal_id"].every((key) => typeof input[key] === "string" && input[key])) {
    throw failure(400, "Expected an inventory fingerprint, occurrence and personal exercise ID.");
  }
  return transaction(db, async (conn) => {
    const report = await inventory(conn, userId);
    if (report.fingerprint !== input.fingerprint) throw failure(409, "Source records changed; reload the inventory.");
    if (!report.occurrences.some((item) => ["source", "record_id", "source_version", "location"].every((key) => item[key] === input[key]))) {
      throw failure(404, "Exercise occurrence not found.");
    }
    if (!(await all(conn, "SELECT id FROM personal_exercises WHERE user_id = ? AND id = ?", [userId, input.personal_id])).length) {
      throw failure(404, "Personal exercise not found.");
    }
    await run(conn, `INSERT INTO exercise_occurrence_mappings (user_id, source, record_id, source_version, location, personal_id)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, source, record_id, source_version, location)
      DO UPDATE SET personal_id = excluded.personal_id`,
    [userId, input.source, input.record_id, input.source_version, input.location, input.personal_id]);
    return inventory(conn, userId);
  });
}

async function review(db, userId, input) {
  const fields = ["fingerprint", "source", "record_id", "source_version", "location", "reason"];
  if (!isObject(input) || Object.keys(input).some((key) => ![...fields, "spans"].includes(key)) ||
      !fields.every((key) => typeof input[key] === "string" && input[key]) ||
      !Array.isArray(input.spans) || input.spans.length > 2000) {
    throw failure(400, "Expected an inventory fingerprint, reviewable source and text spans.");
  }
  return transaction(db, async (conn) => {
    const report = await inventory(conn, userId);
    if (report.fingerprint !== input.fingerprint) throw failure(409, "Source records or reviews changed; reload the inventory.");
    const blocker = report.blockers.find((item) => item.reviewable &&
      fields.filter((key) => key !== "fingerprint").every((key) => item[key] === input[key]));
    if (!blocker) throw failure(404, "Reviewable source not found.");
    if (blocker.reason === "ambiguous_exercise_text" && input.spans.length === 0) {
      throw failure(400, "Identify at least one exercise in the ambiguous text.");
    }
    let previousEnd = 0;
    for (const span of input.spans) {
      if (!Array.isArray(span) || span.length !== 2 || !span.every(Number.isSafeInteger) ||
          span[0] < previousEnd || span[0] >= span[1] || span[1] > blocker.raw_value.length ||
          !blocker.raw_value.slice(span[0], span[1]).trim()) {
        throw failure(400, "Text spans must be ordered, non-overlapping and within the original text.");
      }
      previousEnd = span[1];
    }
    await run(conn, `INSERT INTO exercise_coverage_reviews (user_id, source, record_id, source_version, location, reason, spans)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [userId, input.source, input.record_id, input.source_version, input.location, input.reason, JSON.stringify(input.spans)]);
    return inventory(conn, userId);
  });
}

module.exports = { catalog, initialize, listPersonal, createPersonal, updatePersonal, inventory, reconcile, assign, review };
