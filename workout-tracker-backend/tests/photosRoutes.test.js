const request = require("supertest");
const express = require("express");
const sqlite3 = require("sqlite3");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const createPhotosRouter = require("../routes/photosRoutes");

jest.mock("../config/auth", () => ({
  requireUser: async (req, res) => {
    const userId = req.get("X-Test-User");
    return userId ? { userId } : (res.sendStatus(401), null);
  },
}));

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a+XcAAAAASUVORK5CYII=",
  "base64",
);
const date = "2025-01-01";

describe("photosRoutes", () => {
  let db;
  let app;
  let root;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "repify-photos-"));
    db = new sqlite3.Database(":memory:");
    await promisify(db.exec.bind(db))(`CREATE TABLE photos (
      id INTEGER PRIMARY KEY, user_id TEXT, date TEXT, kind TEXT, path TEXT,
      mime TEXT, redacted INTEGER, original_sha256 TEXT, UNIQUE(user_id, date, kind)
    )`);
    app = express().use(createPhotosRouter(db, { uploadsRoot: root }));
  });

  afterEach(async () => {
    await promisify(db.close.bind(db))();
    await fs.rm(root, { recursive: true, force: true });
  });

  function upload(user = "owner", fields = {}, contents = png) {
    const req = request(app).post("/api/photos/upload");
    if (user) req.set("X-Test-User", user);
    return req
      .field("date", fields.date ?? date)
      .field("kind", "front")
      .field("redacted", fields.redacted ?? "1")
      .attach("photo", contents, "fixture.png");
  }

  test("authenticates before accepting a file and cleans up rejected uploads", async () => {
    await upload(null).expect(401);
    expect(await fs.readdir(root)).toEqual([]);

    await upload("owner", { redacted: "0" }).expect(400);
    await upload("owner", { date: "2025-02-29" }).expect(400);
    await upload("owner", {}, Buffer.from("not an image")).expect(415);
    expect(await fs.readdir(root)).toEqual(["_tmp"]);
    expect(await fs.readdir(path.join(root, "_tmp"))).toEqual([]);
  });

  test("serves saved photos exclusively to their owner and replaces old files", async () => {
    const first = await upload().expect(200);
    const storedFiles = await fs.readdir(root);
    expect(storedFiles).toContain("_tmp");
    expect(storedFiles.filter((filename) => filename !== "_tmp"))
      .toEqual([expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)]);
    const url = "/api/" + first.body.path;
    await request(app).get(url).expect(401);
    await request(app).get(url).set("X-Test-User", "other").expect(404);
    const photo = await request(app).get(url).set("X-Test-User", "owner")
      .expect("Content-Type", /image\/png/).expect("Cache-Control", /no-store/).expect(200);
    expect(photo.body).toEqual(png);

    const list = await request(app).get("/api/photos").query({ date }).set("X-Test-User", "owner").expect(200);
    expect(list.body.items[0].path).toEqual(first.body.path);
    await request(app).get("/api/photos").set("X-Test-User", "owner").expect(400);
    const replaced = await upload().expect(200);
    expect(replaced.body.path).toEqual(first.body.path);
    expect((await fs.readdir(root)).filter((name) => name !== "_tmp"))
      .toEqual([expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)]);
  });

  test("cleans up files when the database cannot save an upload", async () => {
    await promisify(db.exec.bind(db))(`
      CREATE TRIGGER reject_photo BEFORE INSERT ON photos
      BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END;
    `);
    await upload().expect(500);
    expect(await fs.readdir(root)).toEqual(["_tmp"]);
    expect(await fs.readdir(path.join(root, "_tmp"))).toEqual([]);
  });

  test("retrieves a photo already stored in the legacy layout", async () => {
    const filename = path.join("owner", date, "front.png");
    await fs.mkdir(path.join(root, "owner", date), { recursive: true });
    await fs.writeFile(path.join(root, filename), png);
    await promisify(db.run.bind(db))(
      "INSERT INTO photos (user_id, date, kind, path, redacted) VALUES (?, ?, ?, ?, 1)",
      ["owner", date, "front", "uploads/photos/" + filename],
    );
    await request(app).get("/api/photos/1/content").set("X-Test-User", "owner").expect(200);
  });

  test.each([
    "uploads/photos/../../outside.png",
    "uploads/photos/owner/2025-01-02/front.png",
    "uploads/photos/owner/2025-01-01/side.png",
    "uploads/photos/other/2025-01-01/front.png",
  ])("rejects an invalid or mismatched stored path: %s", async (storedPath) => {
    await promisify(db.run.bind(db))(
      "INSERT INTO photos (user_id, date, kind, path, redacted) VALUES (?, ?, ?, ?, 1)",
      ["owner", date, "front", storedPath],
    );
    await request(app).get("/api/photos/1/content").set("X-Test-User", "owner").expect(404);
  });

  test("does not read or delete a symlink target outside the photo directory", async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "repify-outside-"));
    try {
      const outside = path.join(outsideDir, "photo.png");
      const filename = "12345678-1234-1234-1234-123456789abc.png";
      await fs.writeFile(outside, png);
      await fs.symlink(outside, path.join(root, filename));
      await promisify(db.run.bind(db))(
        "INSERT INTO photos (user_id, date, kind, path, redacted) VALUES (?, ?, ?, ?, 1)",
        ["owner", date, "front", "uploads/photos/" + filename],
      );
      await request(app).get("/api/photos/1/content").set("X-Test-User", "owner").expect(404);
      await upload().expect(200);
      expect(await fs.readFile(outside)).toEqual(png);
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });

  test("retrieves a UUID filename with an existing image extension", async () => {
    const filename = "12345678-1234-1234-1234-123456789abc.png";
    await fs.writeFile(path.join(root, filename), png);
    await promisify(db.run.bind(db))(
      "INSERT INTO photos (user_id, date, kind, path, redacted) VALUES (?, ?, ?, ?, 1)",
      ["owner", date, "front", "uploads/photos/" + filename],
    );
    const response = await request(app).get("/api/photos/1/content")
      .set("X-Test-User", "owner").expect(200);
    expect(response.body).toEqual(png);
  });
});
