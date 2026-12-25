const express = require("express");
const sqlite3 = require("sqlite3");
const request = require("supertest");
const { promisify } = require("node:util");

test("starts and responds without an OpenAI key", async () => {
  const previous = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  const db = new sqlite3.Database(":memory:");
  jest.doMock("../db/connection", () => db);
  jest.doMock("dotenv", () => ({ config: () => ({ parsed: {} }) }));
  jest.doMock("../config/auth", () => ({
    requireUser: async () => ({ userId: "test-user" }),
    requireCsrf: async () => true,
  }));
  let app;
  const listen = jest.spyOn(express.application, "listen").mockImplementation(function () {
    app = this;
  });
  try {
    require("../server");
    expect(app).toBeDefined();
    await request(app).post("/api/nutrition/estimate")
      .send({ nutrition: { breakfast_desc: "eggs" } }).expect(503);
  } finally {
    listen.mockRestore();
    await promisify(db.close.bind(db))();
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
  }
});
