const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { promisify } = require("node:util");
const { createHash, randomBytes } = require("node:crypto");
const sqlite3 = require("sqlite3");
const { run } = require("../services/dailyPlanStore");
const identity = require("../services/identityStore");
const integrations = require("../services/integrationConfigStore");
const sessions = require("../services/sessionV2Store");
const { saveWorkout, getWorkout } = require("../services/plannerStore");
const { syntheticAuthenticator } = require("./syntheticWebauthn");

const pocketImage = "pocketid/pocket-id@sha256:a8ea109244b62dec1384f70715ba6a9b1a3a155f86c6bcf8792a08915f85611d";
const curlImage = "curlimages/curl@sha256:7e4453d5b75226300a567e6b7b865d8c0da503d1550bbf5cd57849d69c8d9d4c";
const issuer = "http://localhost:1411";
const syntheticKey = "c3ludGhldGljLW1zNS10ZXN0LWtleS1ub3QtcHJvZA==";
const docker = (args, options = {}) => execFileSync("docker", args, {
  timeout: 60000, maxBuffer: 32 * 1024 * 1024, stdio: "pipe", ...options,
});

function containerArgs(data, cache, key = syntheticKey) {
  return ["--network", "none", "--user", "0:0", "--read-only", "--tmpfs", "/tmp",
    "-e", `APP_URL=${issuer}`, "-e", `ENCRYPTION_KEY=${key}`,
    "-v", `${data}:/app/data`, "-v", `${cache}:/app/cache`, pocketImage];
}

function request(container, endpoint, body, allowError = false) {
  const args = ["run", "--rm", "-i", "--network", `container:${container}`, curlImage,
    "-sS", "--max-time", "10", ...(allowError ? ["-o", "/dev/null", "-w", "%{http_code}"] : ["-f"]),
    "-H", `Origin: ${issuer}`];
  if (body !== undefined) args.push("-H", "Content-Type: application/json", "--data-binary", "@-");
  args.push(`http://127.0.0.1:1411${endpoint}`);
  return docker(args, { input: body === undefined ? "" : JSON.stringify(body) }).toString();
}

function sessionRequest(container, endpoint, { body, cookie } = {}) {
  const args = ["run", "--rm", "-i", "--network", `container:${container}`, curlImage,
    "-sS", "-i", "--max-time", "10", "-H", `Origin: ${issuer}`];
  if (cookie) args.push("-H", `Cookie: ${cookie}`);
  if (body !== undefined) args.push("-H", "Content-Type: application/json", "--data-binary", "@-");
  args.push(`http://127.0.0.1:1411${endpoint}`);
  const response = docker(args, { input: body === undefined ? "" : JSON.stringify(body) }).toString();
  const separator = response.indexOf("\r\n\r\n");
  if (separator < 0) throw new Error("Synthetic Pocket ID response omitted headers.");
  const headers = response.slice(0, separator).split("\r\n");
  if (!/^HTTP\/\S+ 2\d\d\b/.test(headers[0])) throw new Error(`Synthetic Pocket ID request failed: ${response.slice(separator + 4)}`);
  const cookies = headers.filter((header) => /^set-cookie:/i.test(header))
    .map((header) => header.slice(header.indexOf(":") + 1).trim().split(";")[0]).join("; ");
  return { body: JSON.parse(response.slice(separator + 4)), cookie: cookies };
}

function protocolRequest(container, endpoint, { cookie, form, bearer, basic } = {}) {
  const args = ["run", "--rm", "-i", "--network", `container:${container}`, curlImage,
    "-sS", "-i", "--max-time", "10"];
  if (cookie) args.push("-H", `Cookie: ${cookie}`);
  if (bearer) args.push("-H", `Authorization: Bearer ${bearer}`);
  if (basic) args.push("-u", `${basic.id}:${basic.secret}`);
  if (form) args.push("-H", "Content-Type: application/x-www-form-urlencoded", "--data-binary", "@-");
  args.push(`http://127.0.0.1:1411${endpoint}`);
  const response = docker(args, { input: form?.toString() ?? "" }).toString();
  const separator = response.indexOf("\r\n\r\n");
  if (separator < 0) throw new Error("Synthetic OIDC response omitted headers.");
  const headers = response.slice(0, separator).split("\r\n");
  return {
    status: Number(headers[0].split(" ")[1]),
    location: headers.find((line) => /^location:/i.test(line))?.slice("location:".length).trim(),
    body: response.slice(separator + 4),
  };
}

async function healthy(container) {
  for (let attempt = 0; attempt < 45; attempt++) {
    try {
      docker(["exec", container, "/app/pocket-id", "healthcheck"], { timeout: 10000 });
      return;
    } catch (error) {
      if (attempt === 44) throw new Error("Synthetic Pocket ID failed its health check.", { cause: error });
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

function snapshot(db, destination) {
  return new Promise((resolve, reject) => {
    const backup = db.backup(destination, (error) => {
      if (error) return reject(error);
      backup.step(-1, (stepError, completed) => backup.finish((finishError) => {
        if (stepError || finishError) reject(stepError || finishError);
        else if (!completed) reject(new Error("SQLite backup did not complete."));
        else resolve();
      }));
    });
  });
}

test("rehearses synthetic Pocket ID, MetricCore and MCP recovery with the same subject", async () => {
  if (!process.env.MCP_REPO) throw new Error("MCP_REPO must point to a built Zwift-MCP checkout.");
  for (const image of [pocketImage, curlImage]) {
    try { docker(["image", "inspect", image]); }
    catch (error) { throw new Error(`Required local test image is unavailable: ${image}`, { cause: error }); }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "metriccore-pocket-restore-"));
  const source = path.join(dir, "pocket-source");
  const restored = path.join(dir, "pocket-restored");
  const sourceCache = path.join(dir, "source-cache");
  const restoredCache = path.join(dir, "restored-cache");
  const wrongKeyData = path.join(dir, "wrong-key");
  const wrongKeyCache = path.join(dir, "wrong-key-cache");
  for (const folder of [source, restored, sourceCache, restoredCache, wrongKeyData, wrongKeyCache]) fs.mkdirSync(folder, { mode: 0o700 });
  const containers = [];
  let metric, recoveredMetric;
  try {
    const sourceId = docker(["create", ...containerArgs(source, sourceCache)]).toString().trim();
    containers.push(sourceId);
    docker(["start", sourceId]);
    await healthy(sourceId);
    const originalUser = JSON.parse(request(sourceId, "/api/signup/setup", {
      username: "synthetic-admin", firstName: "Synthetic", lastName: "Rehearsal", email: "synthetic@example.invalid",
    }));
    expect(originalUser).toMatchObject({ username: "synthetic-admin", isAdmin: true });
    expect(typeof originalUser.id).toBe("string");
    const setupTokenOutput = docker(["exec", sourceId, "/app/pocket-id", "one-time-access-token", "synthetic-admin"]).toString();
    const setupToken = setupTokenOutput.match(/\/lc\/([^\s]+)/)?.[1];
    if (!setupToken) throw new Error("Synthetic setup token was not generated.");
    const sourceLogin = sessionRequest(sourceId, "/api/one-time-access-token", { body: { token: setupToken } });
    expect(sourceLogin.body.id).toBe(originalUser.id);
    expect(sourceLogin.cookie).toBeTruthy();
    const authenticator = syntheticAuthenticator(issuer);
    const registration = sessionRequest(sourceId, "/api/webauthn/register/start", { cookie: sourceLogin.cookie });
    expect(registration.cookie).toBeTruthy();
    expect(Buffer.from(registration.body.user.id, "base64url").toString()).toBe(originalUser.id);
    sessionRequest(sourceId, "/api/webauthn/register/finish", {
      cookie: `${sourceLogin.cookie}; ${registration.cookie}`, body: authenticator.register(registration.body),
    });
    const login = (container) => {
      const start = sessionRequest(container, "/api/webauthn/login/start");
      expect(start.cookie).toBeTruthy();
      return sessionRequest(container, "/api/webauthn/login/finish", {
        cookie: start.cookie, body: authenticator.authenticate(start.body),
      });
    };
    expect(login(sourceId).body.id).toBe(originalUser.id);
    const clientInput = { id: "synthetic-client", name: "Synthetic client", isPublic: true,
      pkceEnabled: true, skipConsent: true, callbackURLs: ["https://client.example.invalid/callback"] };
    const createdClient = sessionRequest(sourceId, "/api/admin/clients", { cookie: sourceLogin.cookie, body: clientInput }).body;
    expect(createdClient).toMatchObject(clientInput);
    const confidentialInput = { ...clientInput, id: "synthetic-confidential", name: "Synthetic confidential",
      isPublic: false, skipConsent: false };
    const confidentialClient = sessionRequest(sourceId, "/api/admin/clients",
      { cookie: sourceLogin.cookie, body: confidentialInput }).body;
    expect(confidentialClient).toMatchObject(confidentialInput);
    const confidentialSecret = randomBytes(32).toString("base64url");
    const createdSecret = sessionRequest(sourceId, `/api/admin/clients/${confidentialClient.id}/secrets`,
      { cookie: sourceLogin.cookie, body: { secret: confidentialSecret } }).body;
    expect(createdSecret.secret).toBe(confidentialSecret);
    const discovery = JSON.parse(request(sourceId, "/.well-known/openid-configuration"));
    const jwks = JSON.parse(request(sourceId, "/.well-known/jwks.json"));
    expect(discovery.issuer).toBe(issuer);
    expect(jwks.keys.length).toBeGreaterThan(0);
    const verifier = "synthetic-verifier-for-isolated-rehearsal-0123456789";
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const userInfoPath = new URL(discovery.userinfo_endpoint).pathname;
    const issueGrant = (client, secret) => {
      const authorization = new URLSearchParams({ response_type: "code", client_id: client.id,
        redirect_uri: client.callbackURLs[0], scope: "openid offline_access", state: "synthetic-state",
        code_challenge: challenge, code_challenge_method: "S256" });
      let redirect = protocolRequest(sourceId, `/authorize?${authorization}`, { cookie: sourceLogin.cookie });
      expect([302, 303]).toContain(redirect.status);
      if (!client.skipConsent) {
        const interactionURL = new URL(redirect.location, issuer);
        expect(interactionURL.pathname).toBe("/interaction");
        const interaction = interactionURL.searchParams.get("interaction");
        expect(interaction).toBeTruthy();
        const pending = sessionRequest(sourceId, `/api/oidc/interactions/${interaction}`, { cookie: sourceLogin.cookie }).body;
        expect(pending.currentStep).toBe("consent");
        const completed = sessionRequest(sourceId, `/api/oidc/interactions/${interaction}/complete`,
          { cookie: sourceLogin.cookie, body: { step: "consent" } }).body;
        expect(completed.redirectUrl).toMatch(/^\/authorize\?interaction=/);
        redirect = protocolRequest(sourceId, completed.redirectUrl, { cookie: sourceLogin.cookie });
        expect([302, 303]).toContain(redirect.status);
      }
      const callback = new URL(redirect.location);
      expect(`${callback.origin}${callback.pathname}`).toBe(client.callbackURLs[0]);
      expect(callback.searchParams.get("state")).toBe("synthetic-state");
      expect(callback.searchParams.get("code")).toBeTruthy();
      const tokenResponse = protocolRequest(sourceId, new URL(discovery.token_endpoint).pathname, {
        ...(secret ? { basic: { id: client.id, secret } } : {}),
        form: new URLSearchParams({ grant_type: "authorization_code", client_id: client.id,
          redirect_uri: client.callbackURLs[0], code: callback.searchParams.get("code"), code_verifier: verifier }),
      });
      expect(tokenResponse.status).toBe(200);
      const issued = JSON.parse(tokenResponse.body);
      expect(typeof issued.access_token).toBe("string");
      expect(typeof issued.refresh_token).toBe("string");
      const info = protocolRequest(sourceId, userInfoPath, { bearer: issued.access_token });
      expect(info.status).toBe(200);
      expect(JSON.parse(info.body).sub).toBe(originalUser.id);
      return issued;
    };
    const grant = issueGrant(clientInput);
    const confidentialGrant = issueGrant(confidentialInput, confidentialSecret);
    fs.writeFileSync(path.join(source, "uploads", "synthetic.txt"), "synthetic-identity-upload");
    const tokenOutput = docker(["exec", sourceId, "/app/pocket-id", "one-time-access-token", "synthetic-admin"]).toString();
    const token = tokenOutput.match(/\/lc\/([^\s]+)/)?.[1];
    if (!token) throw new Error("Synthetic recovery token was not generated.");

    const metricSource = path.join(dir, "metriccore-source.sqlite");
    const metricBackup = path.join(dir, "metriccore-backup.sqlite");
    const metricRestored = path.join(dir, "metriccore-restored.sqlite");
    metric = new sqlite3.Database(metricSource);
    await run(metric, "PRAGMA journal_mode = WAL");
    await run(metric, "PRAGMA wal_autocheckpoint = 0");
    await run(metric, "CREATE TABLE daily_plans (user_id TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL)");
    await run(metric, "CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, date TEXT NOT NULL, data TEXT NOT NULL)");
    await sessions.initialize(metric);
    await identity.ensureIdentitySchema(metric);
    await integrations.ensureIntegrationSchema(metric);
    await run(metric, "INSERT INTO users(user_id) VALUES (?)", ["metric-user"]);
    await run(metric, "INSERT INTO external_identities(issuer,subject,user_id) VALUES (?,?,?)",
      [issuer, originalUser.id, "metric-user"]);
    const key = Buffer.alloc(32, 7);
    await run(metric, "INSERT INTO user_integrations(user_id,provider,athlete_id,encrypted_api_key) VALUES (?,?,?,?)",
      ["metric-user", "intervals.icu", "athlete", integrations.encryptApiKey("test-key", "metric-user", key)]);
    await saveWorkout(metric, "metric-user", "workout", { name: "Synthetic ride" }, "<workout/>");
    const date = "2090-02-01";
    const plan = { version: "DAY_PLAN v2", date, status: "planned",
      sessions: [{ session_id: "ride", sport: "cycling", exercises: [] }] };
    const saved = await sessions.save(metric, "metric-user", "plan", plan, 0);
    const linked = await sessions.setWorkoutLink(metric, "metric-user", date, "ride", { workout_id: "workout" }, saved.revision);
    const activity = { session_id: "actual", sport: "cycling", sets: [],
      provider_activity: { provider: "intervals", account_id: "athlete", external_id: "event" } };
    await sessions.importActivity(metric, "metric-user", date, activity);
    const operation = await sessions.beginWorkoutSync(metric, "metric-user", date, "ride", linked.revision, "athlete", "WORKOUT");
    await sessions.markWorkoutSyncSending(metric, "metric-user", "ride", operation.operation_id);
    await sessions.markWorkoutSyncUncertain(metric, "metric-user", "ride", operation.operation_id);

    const pocketBackup = docker(["exec", sourceId, "/app/pocket-id", "export", "--path", "-"]);
    await snapshot(metric, metricBackup);
    const mcp = execFileSync(process.execPath, [path.join(__dirname, "mcp-backup-restore-client.mjs")], {
      env: { MCP_REPO: process.env.MCP_REPO, RECOVERY_DIR: dir, SYNTHETIC_SUBJECT: originalUser.id },
      timeout: 30000, encoding: "utf8",
    });
    expect(mcp.trim()).toBe("mcp recovery passed");
    expect(JSON.parse(request(sourceId, "/api/one-time-access-token", { token })).id).toBe(originalUser.id);
    fs.writeFileSync(path.join(source, "uploads", "after-snapshot.txt"), "after snapshot");
    await run(metric, "DELETE FROM external_identities WHERE user_id = ?", ["metric-user"]);
    fs.copyFileSync(metricBackup, metricRestored);
    recoveredMetric = new sqlite3.Database(metricRestored);

    docker(["run", "--rm", "-i", ...containerArgs(restored, restoredCache),
      "/app/pocket-id", "import", "--yes", "--path", "-"], { input: pocketBackup });
    const restoredId = docker(["create", ...containerArgs(restored, restoredCache)]).toString().trim();
    containers.push(restoredId);
    docker(["start", restoredId]);
    await healthy(restoredId);
    const restoredDiscovery = JSON.parse(request(restoredId, "/.well-known/openid-configuration"));
    const restoredJwks = JSON.parse(request(restoredId, "/.well-known/jwks.json"));
    expect(restoredDiscovery.issuer).toBe(discovery.issuer);
    expect(restoredDiscovery.jwks_uri).toBe(discovery.jwks_uri);
    const sortKeys = (keys) => [...keys].sort((a, b) => a.kid < b.kid ? -1 : a.kid > b.kid ? 1 : 0);
    expect(sortKeys(restoredJwks.keys)).toEqual(sortKeys(jwks.keys));
    const restoredLogin = sessionRequest(restoredId, "/api/one-time-access-token", { body: { token } });
    const restoredUser = restoredLogin.body;
    expect(restoredUser).toMatchObject({ id: originalUser.id, username: "synthetic-admin", isAdmin: true });
    expect(restoredLogin.cookie).toBeTruthy();
    const restoredClient = sessionRequest(restoredId, `/api/admin/clients/${createdClient.id}`, { cookie: restoredLogin.cookie }).body;
    expect(restoredClient).toMatchObject(clientInput);
    const restoredConfidential = sessionRequest(restoredId, `/api/admin/clients/${confidentialClient.id}`,
      { cookie: restoredLogin.cookie }).body;
    expect(restoredConfidential).toMatchObject(confidentialInput);
    const invalidStart = sessionRequest(restoredId, "/api/webauthn/login/start");
    const invalidAssertion = authenticator.authenticate(invalidStart.body);
    const invalidSignature = Buffer.from(invalidAssertion.response.signature, "base64url");
    invalidSignature[invalidSignature.length - 1] ^= 1;
    invalidAssertion.response.signature = invalidSignature.toString("base64url");
    expect(() => sessionRequest(restoredId, "/api/webauthn/login/finish", {
      cookie: invalidStart.cookie, body: invalidAssertion,
    })).toThrow("webauthn_authentication_failed");
    const passkeyLogin = login(restoredId);
    expect(passkeyLogin.body.id).toBe(originalUser.id);
    expect(passkeyLogin.cookie).toBeTruthy();
    const restoredInfo = protocolRequest(restoredId, userInfoPath, { bearer: grant.access_token });
    expect(restoredInfo.status).toBe(200);
    expect(JSON.parse(restoredInfo.body).sub).toBe(originalUser.id);
    const restoredConfidentialInfo = protocolRequest(restoredId, userInfoPath, { bearer: confidentialGrant.access_token });
    expect(restoredConfidentialInfo.status).toBe(200);
    expect(JSON.parse(restoredConfidentialInfo.body).sub).toBe(originalUser.id);
    const refreshed = protocolRequest(restoredId, new URL(discovery.token_endpoint).pathname, {
      form: new URLSearchParams({ grant_type: "refresh_token", client_id: clientInput.id, refresh_token: grant.refresh_token }),
    });
    expect(refreshed.status).toBe(200);
    const refreshedInfo = protocolRequest(restoredId, userInfoPath, { bearer: JSON.parse(refreshed.body).access_token });
    expect(refreshedInfo.status).toBe(200);
    expect(JSON.parse(refreshedInfo.body).sub).toBe(originalUser.id);
    const confidentialRefresh = protocolRequest(restoredId, new URL(discovery.token_endpoint).pathname, {
      basic: { id: confidentialInput.id, secret: confidentialSecret },
      form: new URLSearchParams({ grant_type: "refresh_token", client_id: confidentialInput.id,
        refresh_token: confidentialGrant.refresh_token }),
    });
    expect(confidentialRefresh.status).toBe(200);
    const confidentialInfo = protocolRequest(restoredId, userInfoPath, {
      bearer: JSON.parse(confidentialRefresh.body).access_token,
    });
    expect(confidentialInfo.status).toBe(200);
    expect(JSON.parse(confidentialInfo.body).sub).toBe(originalUser.id);
    const repeatedAuthorization = new URLSearchParams({ response_type: "code", client_id: confidentialInput.id,
      redirect_uri: confidentialInput.callbackURLs[0], scope: "openid offline_access", state: "after-restore",
      code_challenge: challenge, code_challenge_method: "S256" });
    const consentRestored = protocolRequest(restoredId, `/authorize?${repeatedAuthorization}`, { cookie: restoredLogin.cookie });
    expect([302, 303]).toContain(consentRestored.status);
    const restoredCallback = new URL(consentRestored.location);
    expect(`${restoredCallback.origin}${restoredCallback.pathname}`).toBe(confidentialInput.callbackURLs[0]);
    expect(restoredCallback.searchParams.get("state")).toBe("after-restore");
    expect(restoredCallback.searchParams.get("code")).toBeTruthy();
    expect(Number(request(restoredId, "/api/one-time-access-token", { token }, true))).toBeGreaterThanOrEqual(400);
    expect(fs.readFileSync(path.join(restored, "uploads", "synthetic.txt"), "utf8")).toBe("synthetic-identity-upload");
    expect(fs.existsSync(path.join(restored, "uploads", "after-snapshot.txt"))).toBe(false);
    expect(await identity.findUserByIdentity(recoveredMetric, restoredDiscovery.issuer, restoredUser.id))
      .toEqual({ userId: "metric-user" });
    expect(await identity.findUserByIdentity(recoveredMetric, `${issuer}-other`, restoredUser.id)).toBeUndefined();
    const all = promisify(recoveredMetric.all.bind(recoveredMetric));
    expect(await all("PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
    expect(await all("PRAGMA foreign_key_check")).toEqual([]);
    const [credential] = await all("SELECT encrypted_api_key FROM user_integrations WHERE user_id = 'metric-user'");
    expect(integrations.decryptApiKey(credential.encrypted_api_key, "metric-user", key)).toBe("test-key");
    expect((await sessions.importActivity(recoveredMetric, "metric-user", date, activity)).imported).toBe(false);
    expect((await sessions.get(recoveredMetric, "metric-user", "plan", date)).day).toEqual(linked.day);
    expect((await getWorkout(recoveredMetric, "metric-user", "workout")).xml).toBe("<workout/>");
    expect(await sessions.workoutSyncStatus(recoveredMetric, "metric-user", "ride"))
      .toMatchObject({ operation_id: operation.operation_id, state: "uncertain" });
    await expect(sessions.save(recoveredMetric, "metric-user", "plan", linked.day, linked.revision))
      .rejects.toMatchObject({ status: 409 });

    docker(["run", "--rm", "-i", ...containerArgs(wrongKeyData, wrongKeyCache),
      "/app/pocket-id", "import", "--yes", "--path", "-"], { input: pocketBackup });
    const wrongId = docker(["create", ...containerArgs(wrongKeyData, wrongKeyCache, Buffer.alloc(32, 8).toString("base64"))])
      .toString().trim();
    containers.push(wrongId);
    docker(["start", wrongId]);
    expect(Number(docker(["wait", wrongId], { timeout: 30000 }).toString().trim())).not.toBe(0);
    const logs = spawnSync("docker", ["logs", wrongId], { timeout: 10000 });
    if (logs.error || logs.status !== 0) throw logs.error || new Error("Could not inspect synthetic Pocket ID failure.");
    expect(Buffer.concat([logs.stdout, logs.stderr]).toString()).toMatch(/decrypt/i);
  } finally {
    const errors = [];
    for (const db of [recoveredMetric, metric]) {
      if (db) try { await promisify(db.close.bind(db))(); } catch (error) { errors.push(error); }
    }
    for (const container of containers.reverse()) {
      try { docker(["rm", "-f", container]); } catch (error) { errors.push(error); }
    }
    if (!errors.length) {
      try { fs.rmSync(dir, { recursive: true }); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, `Synthetic recovery cleanup failed: ${dir}`);
  }
}, 180000);
