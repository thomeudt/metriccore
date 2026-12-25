const crypto = require("node:crypto");
const initialized = new WeakMap();
const transactionQueues = new WeakMap();
const chatMigrations = new WeakMap();

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (error) {
      if (error) return reject(error);
      resolve(this);
    });
  });
}

function get(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (error, row) => {
      if (error) return reject(error);
      resolve(row);
    });
  });
}

function ensureIdentitySchema(db) {
  if (!initialized.has(db)) {
    const schema = new Promise((resolve, reject) => db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        user_id TEXT PRIMARY KEY NOT NULL,
        role TEXT NOT NULL DEFAULT 'ATHLETE' CHECK (role IN ('ADMIN', 'ATHLETE')),
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS external_identities (
        issuer TEXT NOT NULL,
        subject TEXT NOT NULL,
        user_id TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (issuer, subject),
        FOREIGN KEY (user_id) REFERENCES users(user_id)
      );
      CREATE INDEX IF NOT EXISTS external_identities_user_id_idx
        ON external_identities(user_id);
    `, async (error) => {
      if (error) return reject(error);
      try {
        const columns = await new Promise((resolveColumns, rejectColumns) => db.all(
          "PRAGMA table_info(users)",
          (pragmaError, rows) => pragmaError ? rejectColumns(pragmaError) : resolveColumns(rows),
        ));
        if (!columns.some((column) => column.name === "role")) {
          await run(db, "ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'ATHLETE'");
        }
        resolve();
      } catch (schemaError) {
        reject(schemaError);
      }
    }));
    initialized.set(db, new Promise((resolve, reject) => {
      schema.then(resolve, (error) => {
        initialized.delete(db);
        reject(error);
      });
    }));
  }
  return initialized.get(db);
}

function validateIdentity(issuer, subject) {
  if (typeof issuer !== "string" || !issuer || issuer.length > 2048) {
    throw new TypeError("Identity issuer must be a non-empty string");
  }
  if (typeof subject !== "string" || !subject || subject.length > 1024) {
    throw new TypeError("Identity subject must be a non-empty string");
  }
}

function withIdentityTransaction(db, operation) {
  const previous = transactionQueues.get(db) || Promise.resolve();
  const current = previous.catch(() => {}).then(async () => {
    await run(db, "BEGIN IMMEDIATE");
    try {
      const result = await operation();
      await run(db, "COMMIT");
      return result;
    } catch (error) {
      await run(db, "ROLLBACK").catch((rollbackError) => {
        console.error("[DB] Identity transaction rollback failed:", rollbackError.message);
      });
      throw error;
    }
  });
  transactionQueues.set(db, current.catch(() => {}));
  return current;
}

function migrateCoachChat(db) {
  if (!chatMigrations.has(db)) {
    const migration = withIdentityTransaction(db, async () => {
      const reference = await get(db, `
        SELECT tables.name AS name
        FROM sqlite_master AS tables, pragma_foreign_key_list(tables.name) AS fk
        WHERE tables.type = 'table'
          AND tables.name NOT IN ('coach_messages', 'coach_conversations')
          AND lower(fk."table") IN ('coach_messages', 'coach_conversations')
        LIMIT 1
      `);
      if (reference) {
        throw new Error(`Cannot remove coach chat tables: ${reference.name} references them`);
      }
      await new Promise((resolve, reject) => db.exec(`
        DROP TABLE IF EXISTS coach_messages;
        DROP TABLE IF EXISTS coach_conversations;
      `, (error) => error ? reject(error) : resolve()));
    });
    chatMigrations.set(db, migration);
    migration.catch(() => chatMigrations.delete(db));
  }
  return chatMigrations.get(db);
}

async function findUserByIdentity(db, issuer, subject) {
  validateIdentity(issuer, subject);
  await ensureIdentitySchema(db);
  return get(db, `
    SELECT users.user_id AS userId
    FROM external_identities
    JOIN users ON users.user_id = external_identities.user_id
    WHERE external_identities.issuer = ? AND external_identities.subject = ?
  `, [issuer, subject]);
}

async function resolveOrCreateIdentity(db, { issuer, subject, legacyUserId, role }) {
  validateIdentity(issuer, subject);
  if (legacyUserId !== undefined && (typeof legacyUserId !== "string" || !legacyUserId)) {
    throw new TypeError("Legacy user ID must be a non-empty string");
  }
  if (role !== undefined && !["ADMIN", "ATHLETE"].includes(role)) {
    throw new TypeError("Invalid user role");
  }
  await ensureIdentitySchema(db);
  return withIdentityTransaction(db, async () => {
    const existing = await get(db,
      "SELECT user_id AS userId FROM external_identities WHERE issuer = ? AND subject = ?",
      [issuer, subject]);
    if (existing) {
      if (role !== undefined) {
        await run(db, "UPDATE users SET role = ? WHERE user_id = ?", [role, existing.userId]);
      }
      return get(db, "SELECT user_id AS userId, role FROM users WHERE user_id = ?", [existing.userId]);
    }

    const userId = legacyUserId || crypto.randomUUID();
    await run(db, "INSERT OR IGNORE INTO users (user_id, role) VALUES (?, ?)", [userId, role || "ATHLETE"]);
    if (role !== undefined) await run(db, "UPDATE users SET role = ? WHERE user_id = ?", [role, userId]);
    await run(db, `
      INSERT INTO external_identities (issuer, subject, user_id)
      VALUES (?, ?, ?)
    `, [issuer, subject, userId]);
    return get(db, "SELECT user_id AS userId, role FROM users WHERE user_id = ?", [userId]);
  });
}

async function linkExternalIdentity(db, {
  userId, issuer, subject, oidcIssuer, oidcSubject, discardMasterplanSha256,
}) {
  validateIdentity(issuer, subject);
  validateIdentity(oidcIssuer, oidcSubject);
  if (typeof userId !== "string" || !userId) throw new TypeError("User ID must be a non-empty string");
  if (discardMasterplanSha256 !== undefined &&
      (typeof discardMasterplanSha256 !== "string" || !/^[a-f0-9]{64}$/.test(discardMasterplanSha256))) {
    throw new TypeError("Invalid masterplan fingerprint");
  }
  await migrateCoachChat(db);
  await ensureIdentitySchema(db);
  return withIdentityTransaction(db, async () => {
    const linkedIdentity = await get(db,
      "SELECT user_id AS userId FROM external_identities WHERE issuer = ? AND subject = ?",
      [oidcIssuer, oidcSubject]);
    if (!linkedIdentity || linkedIdentity.userId !== userId) {
      const error = new Error("The authenticated OIDC identity is not mapped to this account");
      error.code = "OIDC_IDENTITY_MISMATCH";
      throw error;
    }
    const current = await get(db,
      "SELECT user_id AS userId FROM external_identities WHERE issuer = ? AND subject = ?",
      [issuer, subject]);
    let targetUserId = current?.userId || userId;
    const googleIssuer = ["https://accounts.google.com", "accounts.google.com"].includes(issuer);
    if (googleIssuer && !current) {
      const legacyUserId = `google_${subject}`;
      const legacyUser = await get(db, "SELECT 1 AS found FROM users WHERE user_id = ?", [legacyUserId]);
      if (legacyUser) targetUserId = legacyUserId;
      const tables = await new Promise((resolve, reject) => db.all(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        (error, rows) => error ? reject(error) : resolve(rows),
      ));
      let legacyDataExists = false;
      for (const { name } of tables) {
        if (["users", "external_identities", "browser_sessions"].includes(name)) continue;
        const quotedName = `"${name.replace(/"/g, '""')}"`;
        const columns = await new Promise((resolve, reject) => db.all(
          `PRAGMA table_info(${quotedName})`,
          (error, rows) => error ? reject(error) : resolve(rows),
        ));
        if (!columns.some((column) => column.name === "user_id")) continue;
        const legacyRow = await get(db,
          `SELECT 1 AS found FROM ${quotedName} WHERE user_id = ? LIMIT 1`,
          [legacyUserId]);
        if (legacyRow) {
          targetUserId = legacyUserId;
          legacyDataExists = true;
          break;
        }
      }
      if (legacyDataExists) targetUserId = legacyUserId;
    }

    if (targetUserId !== userId) {
      let discardMasterplan = false;
      const tables = await new Promise((resolve, reject) => db.all(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        (error, rows) => error ? reject(error) : resolve(rows),
      ));
      for (const { name } of tables) {
        if (["users", "external_identities", "browser_sessions"].includes(name)) continue;
        const quotedName = `"${name.replace(/"/g, '""')}"`;
        const columns = await new Promise((resolve, reject) => db.all(
          `PRAGMA table_info(${quotedName})`,
          (error, rows) => error ? reject(error) : resolve(rows),
        ));
        if (!columns.some((column) => column.name === "user_id")) continue;
        const row = await get(db, `SELECT 1 AS found FROM ${quotedName} WHERE user_id = ? LIMIT 1`, [userId]);
        if (row) {
          if (name === "masterplan_versions" && googleIssuer &&
              targetUserId === `google_${subject}` && discardMasterplanSha256) {
            const plans = await new Promise((resolve, reject) => db.all(
              "SELECT version, snapshot FROM masterplan_versions WHERE user_id = ?",
              [userId],
              (error, rows) => error ? reject(error) : resolve(rows),
            ));
            if (plans.length === 1 && plans[0].version === 1 &&
                typeof plans[0].snapshot === "string" &&
                crypto.createHash("sha256").update(plans[0].snapshot, "utf8").digest("hex") === discardMasterplanSha256) {
              discardMasterplan = true;
              continue;
            }
          }
          const error = new Error("OIDC account data requires a separate data migration before linking");
          error.code = "LINK_DATA_MIGRATION_REQUIRED";
          throw error;
        }
      }
      if (discardMasterplanSha256 && !discardMasterplan) {
        const error = new Error("The confirmed masterplan no longer matches");
        error.code = "LINK_DATA_MIGRATION_REQUIRED";
        throw error;
      }
      if (discardMasterplan) {
        await run(db, "DELETE FROM masterplan_versions WHERE user_id = ?", [userId]);
      }
    } else if (discardMasterplanSha256) {
      const error = new Error("The confirmed masterplan cannot be discarded for this account link");
      error.code = "LINK_DATA_MIGRATION_REQUIRED";
      throw error;
    }
    await run(db, "INSERT OR IGNORE INTO users (user_id) VALUES (?)", [targetUserId]);
    if (!current || current.userId !== targetUserId) {
      await run(db, `
        INSERT INTO external_identities (issuer, subject, user_id)
        VALUES (?, ?, ?)
      `, [issuer, subject, targetUserId]);
    }
    if (targetUserId !== userId) {
      await run(db, "UPDATE external_identities SET user_id = ? WHERE user_id = ?", [targetUserId, userId]);
      const sessionTable = await get(db,
        "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'browser_sessions'");
      if (sessionTable) {
        await run(db, "UPDATE browser_sessions SET user_id = ? WHERE user_id = ?", [targetUserId, userId]);
      }
      await run(db, "DELETE FROM users WHERE user_id = ?", [userId]);
    }
    return { userId: targetUserId, linked: !current || current.userId !== targetUserId };
  });
}

module.exports = {
  ensureIdentitySchema,
  findUserByIdentity,
  linkExternalIdentity,
  migrateCoachChat,
  resolveOrCreateIdentity,
};
