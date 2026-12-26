import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const repo = process.env.MCP_REPO;
const dir = process.env.RECOVERY_DIR;
if (!repo || !dir) throw new Error("MCP_REPO and RECOVERY_DIR are required.");
const subject = process.env.SYNTHETIC_SUBJECT || "subject";
const { Store } = await import(pathToFileURL(path.join(repo, "dist/store/db.js")));
const key = Buffer.alloc(32, 9).toString("base64");
const source = path.join(dir, "mcp-source.sqlite");
const backup = path.join(dir, "mcp-backup.sqlite");
const restored = path.join(dir, "mcp-restored.sqlite");
const volume = path.join(dir, "mcp-volume.txt");
const savedVolume = path.join(dir, "mcp-volume.backup.txt");
const restoredVolume = path.join(dir, "mcp-volume.restored.txt");
const store = new Store({ DB_PATH: source, TOKEN_ENC_KEY: key });
let recovered;
try {
  store.db.pragma("wal_autocheckpoint = 0");
  store.put("synthetic", "one", { token: store.seal(subject, "synthetic-token") });
  fs.writeFileSync(volume, "synthetic-volume");
  assert.ok(fs.existsSync(`${source}-wal`));
  await store.db.backup(backup);
  fs.copyFileSync(volume, savedVolume);
  store.put("synthetic", "later", { value: "after-snapshot" });
  fs.writeFileSync(volume, "after-snapshot");
  fs.copyFileSync(backup, restored);
  fs.copyFileSync(savedVolume, restoredVolume);
  recovered = new Store({ DB_PATH: restored, TOKEN_ENC_KEY: key });
  assert.equal(recovered.db.pragma("integrity_check", { simple: true }), "ok");
  assert.deepEqual(recovered.db.pragma("foreign_key_check"), []);
  const record = recovered.get("synthetic", "one");
  assert.equal(recovered.open(subject, record.token), "synthetic-token");
  assert.throws(() => recovered.open(`${subject}-other`, record.token));
  const wrongKey = new Store({ DB_PATH: restored, TOKEN_ENC_KEY: Buffer.alloc(32, 8).toString("base64") });
  try { assert.throws(() => wrongKey.open(subject, record.token)); }
  finally { wrongKey.db.close(); }
  assert.equal(recovered.get("synthetic", "later"), undefined);
  assert.equal(fs.readFileSync(restoredVolume, "utf8"), "synthetic-volume");
  console.log("mcp recovery passed");
} finally {
  recovered?.db.close();
  store.db.close();
}
