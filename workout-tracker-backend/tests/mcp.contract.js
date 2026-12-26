const express = require("express");
const sqlite3 = require("sqlite3");
const { promisify } = require("node:util");
const { execFile } = require("node:child_process");
const { mkdtempSync, unlinkSync, rmdirSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");

test("the real MCP client interoperates with the isolated MetricCore API", async () => {
  if (!process.env.MCP_REPO) throw new Error("MCP_REPO must point to a built Zwift-MCP checkout.");
  const dir = mkdtempSync(path.join(tmpdir(), "metriccore-contract-"));
  const file = path.join(dir, "test.sqlite");
  const db = new sqlite3.Database(file);
  db.configure("busyTimeout", 5000);
  let listener;
  const previousFlag = process.env.METRICCORE_SESSION_V2_EXPERIMENTAL;
  const previousCutover = process.env.METRICCORE_SESSION_V2_CUTOVER_DATE;
  try {
    await promisify(db.exec.bind(db))(
      `CREATE TABLE actuals (id INTEGER PRIMARY KEY, user_id TEXT, date TEXT NOT NULL, data TEXT NOT NULL);
       INSERT INTO actuals (user_id, date, data)
       VALUES ('historical-installation', '1900-01-01', '{"date":"1900-01-01"}');`,
    );
    if (process.env.EXPECT_SESSION_V2) {
      await promisify(db.run.bind(db))(
        "INSERT INTO actuals (user_id, date, data) VALUES (?, ?, ?)",
        ["contract-user-a", "2090-01-08", '{"date":"2090-01-08","sleep_h":7}'],
      );
    }
    jest.doMock("../db/connection", () => db);
    jest.doMock("../config/auth", () => ({
      requireUser: async (req, res) => {
        const token = req.get("authorization");
        if (token === "Bearer contract-user-a") return { userId: "contract-user-a" };
        if (token === "Bearer contract-user-b") return { userId: "contract-user-b" };
        res.sendStatus(401);
        return null;
      },
      requireCsrf: async () => true,
    }));
    jest.doMock("dotenv", () => ({ config: () => ({ parsed: {} }) }));
    jest.doMock("../services/openaiClient", () => ({}));
    let app;
    const originalListen = express.application.listen;
    const listen = jest.spyOn(express.application, "listen").mockImplementation(function () {
      app = this;
    });
    try {
      if (process.env.EXPECT_SESSION_V2) {
        process.env.METRICCORE_SESSION_V2_EXPERIMENTAL = "true";
        process.env.METRICCORE_SESSION_V2_CUTOVER_DATE = "2090-01-01";
      } else {
        delete process.env.METRICCORE_SESSION_V2_EXPERIMENTAL;
        delete process.env.METRICCORE_SESSION_V2_CUTOVER_DATE;
      }
      require("../server");
    } finally {
      listen.mockRestore();
    }
    listener = originalListen.call(app, 0, "127.0.0.1");
    await new Promise((resolve, reject) => {
      listener.once("listening", resolve);
      listener.once("error", reject);
    });
    const address = listener.address();
    const run = promisify(execFile);
    const { stdout } = await run(process.execPath, [path.join(__dirname, "mcp-contract-client.mjs")], {
      env: {
        MCP_REPO: process.env.MCP_REPO,
        CONTRACT_URL: `http://127.0.0.1:${address.port}`,
        ...(process.env.EXPECT_COACHING_CONTEXT ? { EXPECT_COACHING_CONTEXT: "1" } : {}),
        ...(process.env.EXPECT_SESSION_V2 ? { EXPECT_SESSION_V2: "1" } : {}),
        ...(process.env.EXPECT_ACTUALS_REVISIONS ? { EXPECT_ACTUALS_REVISIONS: "1" } : {}),
        ...(process.env.EXPECT_PLAN_TARGET_OPERATIONS ? { EXPECT_PLAN_TARGET_OPERATIONS: "1" } : {}),
      },
      timeout: 15000,
    });
    expect(stdout.trim()).toMatch(/(?:^|\n)contract passed$/);
    if (stdout.includes("coaching context contract not run")) {
      console.warn("Coaching context contract not run: the MCP build predates this tool.");
    }
  } finally {
    if (listener) await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
    await promisify(db.close.bind(db))();
    unlinkSync(file);
    rmdirSync(dir);
    if (previousFlag === undefined) delete process.env.METRICCORE_SESSION_V2_EXPERIMENTAL;
    else process.env.METRICCORE_SESSION_V2_EXPERIMENTAL = previousFlag;
    if (previousCutover === undefined) delete process.env.METRICCORE_SESSION_V2_CUTOVER_DATE;
    else process.env.METRICCORE_SESSION_V2_CUTOVER_DATE = previousCutover;
  }
}, 30000);
