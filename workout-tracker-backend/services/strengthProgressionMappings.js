const { createHash } = require("node:crypto");
const { all, transaction } = require("./dailyPlanStore");
const { version } = require("./actuals");

const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

async function strengthProgressionMappings(db, userId) {
  return transaction(db, async (conn) => {
    const tables = new Set((await all(conn, "SELECT name FROM sqlite_master WHERE type = 'table'")).map((row) => row.name));
    if (!["actuals", "personal_exercises", "exercise_occurrence_mappings"].every((name) => tables.has(name))) {
      return { available: false, mappings: [] };
    }
    const columns = await all(conn, "PRAGMA table_info(actuals)");
    if (!columns.some((column) => column.name === "mutation_revision")) return { available: false, mappings: [] };
    const rows = await all(conn, `SELECT id, date, data, mutation_revision FROM actuals WHERE user_id = ?`, [userId]);
    const records = new Map(rows.map((row) => [String(row.id), {
      sourceVersion: digest([String(row.id), row.date, row.data, row.mutation_revision]),
      revision: version(row),
    }]));
    const mappings = await all(conn, `SELECT m.record_id, m.source_version, m.location, m.personal_id,
      p.exercise_id, p.variant_id FROM exercise_occurrence_mappings m
      JOIN personal_exercises p ON p.user_id = m.user_id AND p.id = m.personal_id
      WHERE m.user_id = ? AND m.source = 'actuals'`, [userId]);
    let omitted = 0;
    const usable = mappings.flatMap((mapping) => {
      const record = records.get(mapping.record_id);
      if (!record || record.sourceVersion !== mapping.source_version ||
          !/^\/gym\/sets\/(?:0|[1-9]\d*)\/exercise$/.test(mapping.location)) {
        omitted++;
        return [];
      }
      return [{ legacy_id: mapping.record_id, revision: record.revision, location: mapping.location,
        personal_exercise_id: mapping.personal_id, exercise_id: mapping.exercise_id, variant_id: mapping.variant_id }];
    });
    return { available: true, mappings: usable, omitted };
  }, "DEFERRED");
}

module.exports = { strengthProgressionMappings };
