const express = require("express");
const path = require("node:path");
const fs = require("node:fs/promises");
const { randomUUID, createHash } = require("node:crypto");
const { createReadStream } = require("node:fs");
const { promisify } = require("node:util");
const multer = require("multer");
const { requireUser } = require("../config/auth");

const photoKinds = new Set(["front", "side", "back", "lat"]);
const pathPrefix = "uploads/photos/";
const jpegHeader = Buffer.from([0xff, 0xd8, 0xff]);
const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function validDate(date) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const time = Date.parse(date);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date;
}

function photoContentPath(id) {
  return `photos/${id}/content`;
}

async function resolveStoredPhoto(root, { path: storedPath, user_id: userId, date, kind }) {
  if (typeof storedPath !== "string" || !storedPath.startsWith(pathPrefix)) return null;
  const relativePath = storedPath.slice(pathPrefix.length);
  const currentMatch = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.(jpg|png))?$/.exec(relativePath);
  const legacyMatch = /^([A-Za-z0-9_-]+)\/(\d{4}-\d{2}-\d{2})\/(front|side|back|lat)\.(jpg|png)$/.exec(relativePath);
  const safeRelativePath = currentMatch
    ? `${currentMatch[1]}${currentMatch[2] ? `.${currentMatch[2]}` : ""}`
    : legacyMatch && legacyMatch[1] === userId && legacyMatch[2] === date &&
        legacyMatch[3] === kind && validDate(legacyMatch[2]) && photoKinds.has(legacyMatch[3])
      ? path.join(legacyMatch[1], legacyMatch[2], `${legacyMatch[3]}.${legacyMatch[4]}`)
      : null;
  if (!safeRelativePath) return null;
  const filename = path.resolve(root, safeRelativePath);
  if (!filename.startsWith(root + path.sep)) return null;
  try {
    const [realRoot, realFile] = await Promise.all([fs.realpath(root), fs.realpath(filename)]);
    if (!realFile.startsWith(realRoot + path.sep)) return null;
    return realFile === path.resolve(realRoot, safeRelativePath) ? realFile : null;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function imageMime(root, filename) {
  const resolved = path.resolve(filename);
  if (!resolved.startsWith(root + path.sep)) throw new Error("Photo path is outside the upload directory");
  const file = await fs.open(resolved, "r");
  try {
    const header = Buffer.alloc(pngHeader.length);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    if (bytesRead >= 8 && header.equals(pngHeader)) return "image/png";
    if (bytesRead >= 3 && header.subarray(0, 3).equals(jpegHeader)) return "image/jpeg";
    return null;
  } finally {
    await file.close();
  }
}

async function removeFile(root, filename) {
  if (filename) {
    const resolved = path.resolve(filename);
    if (!resolved.startsWith(root + path.sep)) throw new Error("Photo path is outside the upload directory");
    await fs.rm(resolved, { force: true }).catch((error) => {
      console.error("Could not remove photo file:", error.code);
    });
  }
}

module.exports = function createPhotosRouter(
  db,
  { uploadsRoot = path.resolve("uploads", "photos") } = {},
) {
  const router = express.Router();
  const root = path.resolve(uploadsRoot);
  const tmpDir = path.join(root, "_tmp");
  const get = promisify(db.get.bind(db));
  const all = promisify(db.all.bind(db));

  const upload = multer({
    storage: multer.diskStorage({
      destination(_req, _file, callback) {
        fs.mkdir(tmpDir, { recursive: true, mode: 0o700 }).then(
          () => callback(null, tmpDir),
          callback,
        );
      },
      filename(_req, _file, callback) {
        callback(null, randomUUID());
      },
    }),
    limits: { fileSize: 12 * 1024 * 1024, files: 1, fields: 3, fieldSize: 64, parts: 4 },
  });

  async function authenticate(req, res, next) {
    res.set("Cache-Control", "private, no-store");
    const user = await requireUser(req, res);
    if (!user) return;
    res.locals.userId = user.userId;
    next();
  }

  router.get("/api/photos", authenticate, async (req, res) => {
    const date = req.query.date;
    if (!validDate(date)) return res.status(400).json({ error: "Valid date required (YYYY-MM-DD)" });
    const rows = await all(
      "SELECT * FROM photos WHERE user_id = ? AND date = ? ORDER BY kind ASC",
      [res.locals.userId, date],
    );
    res.json({ items: rows.map((row) => ({ ...row, path: photoContentPath(row.id) })) });
  });

  router.get("/api/photos/:id/content", authenticate, async (req, res, next) => {
    const { id } = req.params;
    if (!/^[1-9]\d*$/.test(id)) return res.sendStatus(404);
    const row = await get("SELECT path, user_id, date, kind FROM photos WHERE id = ? AND user_id = ?", [
      id,
      res.locals.userId,
    ]);
    const filename = row && await resolveStoredPhoto(root, row);
    if (!filename) return res.sendStatus(404);
    const realRoot = await fs.realpath(root);
    const mime = await imageMime(realRoot, filename).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!mime) return res.sendStatus(404);
    res.set("X-Content-Type-Options", "nosniff");
    res.type(mime);
    res.sendFile(filename, { cacheControl: false, lastModified: false, dotfiles: "allow" }, (error) => {
      if (error) next(error);
    });
  });

  router.post("/api/photos/upload", authenticate, upload.single("photo"), async (req, res) => {
    let tmpPath;
    let finalPath;
    const rejectUpload = async (status, error) => {
      await removeFile(tmpDir, tmpPath);
      tmpPath = undefined;
      await removeFile(root, finalPath);
      finalPath = undefined;
      return res.status(status).json({ error });
    };
    try {
      if (req.file?.path) {
        const candidate = path.resolve(req.file.path);
        if (!candidate.startsWith(tmpDir + path.sep)) throw new Error("Temporary photo path is invalid");
        tmpPath = candidate;
      }
      const { date, kind, redacted } = req.body || {};
      if (!validDate(date)) return await rejectUpload(400, "Valid date required (YYYY-MM-DD)");
      if (!photoKinds.has(kind)) return await rejectUpload(400, "Invalid photo kind");
      if (redacted !== "1") return await rejectUpload(400, "Only redacted photos are accepted");
      if (!tmpPath) return await rejectUpload(400, "Photo file required");
      const mime = await imageMime(tmpDir, tmpPath);
      if (!mime || mime !== req.file.mimetype) {
        return await rejectUpload(415, "Expected a JPEG or PNG image");
      }

      const hash = createHash("sha256");
      for await (const chunk of createReadStream(tmpPath)) hash.update(chunk);
      const filename = randomUUID();
      const storedPath = pathPrefix + filename;
      const userId = res.locals.userId;
      const previous = await get("SELECT path FROM photos WHERE user_id = ? AND date = ? AND kind = ?", [
        userId, date, kind,
      ]);
      const targetPath = path.resolve(root, filename);
      if (!targetPath.startsWith(root + path.sep)) throw new Error("Generated photo path is invalid");
      await fs.rename(tmpPath, targetPath);
      finalPath = targetPath;
      // The old path acts as a compare-and-swap when two uploads replace the same photo.
      const saved = await get(
        `INSERT INTO photos (user_id, date, kind, path, mime, redacted, original_sha256)
         SELECT ?, ?, ?, ?, ?, 1, ?
         WHERE ? IS NULL OR EXISTS (
           SELECT 1 FROM photos WHERE user_id = ? AND date = ? AND kind = ? AND path = ?
         )
         ON CONFLICT(user_id, date, kind) DO UPDATE SET
           path = excluded.path, mime = excluded.mime, redacted = 1,
           original_sha256 = excluded.original_sha256
         WHERE photos.path = ?
         RETURNING id`,
        [userId, date, kind, storedPath, mime, hash.digest("hex"),
          previous?.path, userId, date, kind, previous?.path, previous?.path],
      );
      if (!saved) return await rejectUpload(409, "Photo changed during upload. Please try again.");
      finalPath = undefined;
      if (previous) {
        const realRoot = await fs.realpath(root);
        await resolveStoredPhoto(root, { ...previous, user_id: userId, date, kind })
          .then((previousPath) => removeFile(realRoot, previousPath))
          .catch((error) => console.error("Could not resolve previous photo:", error.code));
      }
      res.json({ ok: true, path: photoContentPath(saved.id) });
    } finally {
      await removeFile(tmpDir, tmpPath);
      await removeFile(root, finalPath);
    }
  });

  router.use("/api/photos", (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof multer.MulterError) {
      const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
      return res.status(status).json({ error: status === 413 ? "Photo exceeds 12 MiB" : "Invalid photo upload" });
    }
    if (error.status === 404) return res.sendStatus(404);
    console.error("Photo request failed:", error.code || error.message);
    res.status(500).json({ error: "Photo request failed" });
  });

  return router;
};

module.exports.photoContentPath = photoContentPath;
