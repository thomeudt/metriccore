const crypto = require("node:crypto");

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (error) {
      if (error) return reject(error);
      resolve(this);
    });
  });
}

function get(db, sql, params = []) {
  return new Promise((resolve, reject) => db.get(sql, params, (error, row) =>
    error ? reject(error) : resolve(row)));
}

const WORKOUT_TYPES = Object.freeze(["WORKOUT", "RACE", "NOTE", "OTHER"]);

async function ensureIntegrationSchema(db) {
  await new Promise((resolve, reject) => db.exec(`
    CREATE TABLE IF NOT EXISTS user_integrations (
      user_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      athlete_id TEXT NOT NULL,
      encrypted_api_key TEXT NOT NULL,
      workout_type TEXT NOT NULL DEFAULT 'WORKOUT',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, provider)
    );
  `, async (error) => {
    if (error) return reject(error);
    try {
      const columns = await new Promise((resolveColumns, rejectColumns) => db.all(
        "PRAGMA table_info(user_integrations)",
        (pragmaError, rows) => pragmaError ? rejectColumns(pragmaError) : resolveColumns(rows),
      ));
      if (!columns.some((column) => column.name === "workout_type")) {
        await run(db, "ALTER TABLE user_integrations ADD COLUMN workout_type TEXT NOT NULL DEFAULT 'WORKOUT'");
      }
      resolve();
    } catch (schemaError) {
      reject(schemaError);
    }
  }));
}

function getEncryptionKey(env = process.env) {
  const raw = env.METRICCORE_INTEGRATION_ENCRYPTION_KEY;
  if (!raw) return null;
  if (/^[a-fA-F0-9]{64}$/.test(raw)) return Buffer.from(raw, "hex");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return null;
  try {
    const key = Buffer.from(raw, "base64");
    return key.length === 32 && key.toString("base64") === raw ? key : null;
  } catch {
    return null;
  }
}

function encryptApiKey(apiKey, userId, key = getEncryptionKey()) {
  if (!key || key.length !== 32) throw new Error("A 32-byte integration encryption key is required");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`intervals.icu\0${userId}`));
  const ciphertext = Buffer.concat([cipher.update(apiKey, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
}

function decryptApiKey(encrypted, userId, key = getEncryptionKey()) {
  if (!key || key.length !== 32) throw new Error("A 32-byte integration encryption key is required");
  const bytes = Buffer.from(encrypted, "base64");
  if (bytes.length < 29) throw new Error("Stored integration credential is invalid");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(`intervals.icu\0${userId}`));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
}

async function getIntervalsConfig(db, userId) {
  const columns = await new Promise((resolve, reject) => db.all(
    "PRAGMA table_info(user_integrations)",
    (error, rows) => error ? reject(error) : resolve(rows),
  ));
  if (!columns.length) return null;
  const workoutType = columns.some((column) => column.name === "workout_type")
    ? "workout_type" : "'WORKOUT'";
  const row = await get(db, `
    SELECT athlete_id AS athleteId, encrypted_api_key AS encryptedApiKey,
      ${workoutType} AS workoutType, updated_at AS updatedAt
    FROM user_integrations WHERE user_id = ? AND provider = 'intervals.icu'
  `, [userId]);
  if (!row) return null;
  return {
    athleteId: row.athleteId,
    workoutType: row.workoutType,
    apiKey: decryptApiKey(row.encryptedApiKey, userId),
    updatedAt: row.updatedAt,
  };
}

async function saveIntervalsConfig(db, userId, { athleteId, apiKey, workoutType = "WORKOUT" }) {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(athleteId || "")) {
    throw new TypeError("Invalid Intervals.icu athlete ID");
  }
  if (typeof apiKey !== "string" || apiKey.length < 1 || apiKey.length > 512 ||
      /[\r\n]/.test(apiKey)) {
    throw new TypeError("Invalid Intervals.icu API key");
  }
  if (!WORKOUT_TYPES.includes(workoutType)) {
    throw new TypeError("Invalid Intervals.icu workout type");
  }
  const encrypted = encryptApiKey(apiKey, userId);
  await ensureIntegrationSchema(db);
  await run(db, `
    INSERT INTO user_integrations (user_id, provider, athlete_id, encrypted_api_key, workout_type, updated_at)
    VALUES (?, 'intervals.icu', ?, ?, ?, datetime('now'))
    ON CONFLICT(user_id, provider) DO UPDATE SET
      athlete_id = excluded.athlete_id,
      encrypted_api_key = excluded.encrypted_api_key,
      workout_type = excluded.workout_type,
      updated_at = datetime('now')
  `, [userId, athleteId, encrypted, workoutType]);
}

async function deleteIntervalsConfig(db, userId) {
  await ensureIntegrationSchema(db);
  await run(db, "DELETE FROM user_integrations WHERE user_id = ? AND provider = 'intervals.icu'", [userId]);
}

module.exports = {
  decryptApiKey,
  deleteIntervalsConfig,
  encryptApiKey,
  ensureIntegrationSchema,
  getEncryptionKey,
  getIntervalsConfig,
  saveIntervalsConfig,
  WORKOUT_TYPES,
};
