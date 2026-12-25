const express = require("express");
const sqlite3 = require("sqlite3");
const request = require("supertest");
const { promisify } = require("node:util");

test("server rejects requests when the chat migration cannot run", async () => {
  const db = new sqlite3.Database(":memory:");
  await promisify(db.exec.bind(db))(`
    CREATE TABLE coach_conversations (id INTEGER PRIMARY KEY);
    CREATE TABLE other_data (conversation_id INTEGER REFERENCES coach_conversations(id));
  `);
  jest.doMock("../db/connection", () => db);
  jest.doMock("dotenv", () => ({ config: () => ({ parsed: {} }) }));
  let app;
  const listen = jest.spyOn(express.application, "listen").mockImplementation(function () {
    app = this;
  });
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    require("../server");
    await request(app).get("/api/me").expect(503, { error: "Database migration failed" });
    expect(log).toHaveBeenCalledWith(
      "[DB] Coach chat migration failed:",
      expect.stringContaining("other_data references"),
    );
  } finally {
    listen.mockRestore();
    log.mockRestore();
    await promisify(db.close.bind(db))();
  }
});
