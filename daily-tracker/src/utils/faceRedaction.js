// src/utils/faceRedaction.js
// Detect and cover faces before upload:
// 1) Try Chrome Shape Detection FaceDetector (often unavailable)
// 2) Fallback to MediaPipe Tasks Vision FaceDetector (reliable)
// 3) Block the upload if neither detector returns a face.

let mpInitPromise = null;
let mpDetector = null;

const WASM_BASE =
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0/wasm";

// Model URL from MediaPipe model hosting (downloads model only; images stay local)
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite";

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

async function loadImageFromFile(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return img;
  } finally {
    // revoke after decode, otherwise Safari/Chrome can break the decode
    URL.revokeObjectURL(url);
  }
}

function drawToCanvas(img, maxDim = 2200) {
  const w0 = img.naturalWidth || img.width;
  const h0 = img.naturalHeight || img.height;

  const scale = Math.min(1, maxDim / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * scale));
  const h = Math.max(1, Math.round(h0 * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;

  const ctx = canvas.getContext("2d", { willReadFrequently: false });
  ctx.drawImage(img, 0, 0, w, h);

  return canvas;
}

function cropCanvas(srcCanvas, sx, sy, sw, sh) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(sw));
  c.height = Math.max(1, Math.round(sh));
  const ctx = c.getContext("2d");
  ctx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c;
}

function toBoxFromDomRect(r) {
  // DOMRectReadOnly-like
  const x = r.x ?? r.left ?? 0;
  const y = r.y ?? r.top ?? 0;
  const w = r.width ?? 0;
  const h = r.height ?? 0;
  return { x, y, w, h };
}

async function detectFacesShapeDetection(canvas, debug = false) {
  if (typeof window === "undefined" || !("FaceDetector" in window)) return [];
  try {
    const fd = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 5 });
    const faces = await fd.detect(canvas);
    const boxes = (faces || [])
      .map((f) => toBoxFromDomRect(f.boundingBox))
      .filter((b) => b.w > 0 && b.h > 0);
    if (debug) console.info("[faceRedaction] ShapeDetection faces:", boxes);
    return boxes;
  } catch (e) {
    if (debug) console.warn("[faceRedaction] ShapeDetection failed:", e);
    return [];
  }
}

function readBB(bb) {
  // MediaPipe can expose either originX/originY or origin_x/origin_y depending on build
  const ox = bb?.originX ?? bb?.origin_x ?? 0;
  const oy = bb?.originY ?? bb?.origin_y ?? 0;
  const w = bb?.width ?? 0;
  const h = bb?.height ?? 0;
  return { x: ox, y: oy, w, h };
}

async function initMediaPipeFaceDetector() {
  if (mpDetector) return mpDetector;
  if (mpInitPromise) return mpInitPromise;

  mpInitPromise = (async () => {
    const { FaceDetector, FilesetResolver } = await import(
      "@mediapipe/tasks-vision"
    );

    const vision = await FilesetResolver.forVisionTasks(WASM_BASE);

    // Try GPU first, fallback to CPU if GPU not available
    try {
      mpDetector = await FaceDetector.createFromOptions(vision, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate: "GPU" },
        runningMode: "IMAGE",
        minDetectionConfidence: 0.5,
      });
    } catch {
      mpDetector = await FaceDetector.createFromOptions(vision, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate: "CPU" },
        runningMode: "IMAGE",
        minDetectionConfidence: 0.5,
      });
    }
    return mpDetector;
  })();

  return mpInitPromise;
}

async function detectFacesMediaPipe(canvas, debug = false) {
  try {
    const detector = await initMediaPipeFaceDetector();
    const res = detector.detect(canvas);
    const detections = res?.detections || [];
    const boxes = detections
      .map((d) => readBB(d.boundingBox))
      .filter((b) => b.w > 0 && b.h > 0);
    if (debug) console.info("[faceRedaction] MediaPipe faces:", boxes);
    return boxes;
  } catch (e) {
    if (debug) console.warn("[faceRedaction] MediaPipe failed:", e);
    return [];
  }
}

async function detectFacesWithRetries(canvas, debug = false) {
  const W = canvas.width;
  const H = canvas.height;

  // 1) Full image
  let boxes = await detectFacesShapeDetection(canvas, debug);
  if (boxes.length) return { boxes, method: "shape_full" };

  boxes = await detectFacesMediaPipe(canvas, debug);
  if (boxes.length) return { boxes, method: "mp_full" };

  // 2) Top crop (helps when face is tiny in full-body shots)
  const topH = Math.round(H * 0.55);
  const topCanvas = cropCanvas(canvas, 0, 0, W, topH);

  boxes = await detectFacesShapeDetection(topCanvas, debug);
  if (boxes.length)
    return { boxes, method: "shape_top55", offsetX: 0, offsetY: 0 };

  boxes = await detectFacesMediaPipe(topCanvas, debug);
  if (boxes.length)
    return { boxes, method: "mp_top55", offsetX: 0, offsetY: 0 };

  // 3) Center-top crop (even more aggressive)
  const cw = Math.round(W * 0.7);
  const ch = Math.round(H * 0.65);
  const sx = Math.round((W - cw) / 2);
  const sy = 0;
  const ct = cropCanvas(canvas, sx, sy, cw, ch);

  boxes = await detectFacesShapeDetection(ct, debug);
  if (boxes.length)
    return { boxes, method: "shape_centertop", offsetX: sx, offsetY: sy };

  boxes = await detectFacesMediaPipe(ct, debug);
  if (boxes.length)
    return { boxes, method: "mp_centertop", offsetX: sx, offsetY: sy };

  return { boxes: [], method: "none" };
}

function coverFacesOnCanvas(canvas, boxes, opts = {}) {
  const {
    padXFactor = 0.25,
    padYFactor = 0.45,
    offsetX = 0,
    offsetY = 0,
    debug = false,
  } = opts;

  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#000";

  const W = canvas.width;
  const H = canvas.height;

  for (const b0 of boxes) {
    const b = {
      x: b0.x + offsetX,
      y: b0.y + offsetY,
      w: b0.w,
      h: b0.h,
    };

    const padX = b.w * padXFactor;
    const padY = b.h * padYFactor;

    const x = clamp(Math.floor(b.x - padX), 0, W - 1);
    const y = clamp(Math.floor(b.y - padY), 0, H - 1);
    const w = clamp(Math.ceil(b.w + 2 * padX), 1, W - x);
    const h = clamp(Math.ceil(b.h + 2 * padY), 1, H - y);

    ctx.fillRect(x, y, w, h);
    if (debug) console.info("[faceRedaction] covered box:", { x, y, w, h });
  }
}

async function canvasToFile(canvas, originalName = "photo.jpg") {
  const blob = await new Promise((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", 0.92)
  );
  if (!blob) throw new Error("Foto konnte nicht verarbeitet werden.");
  const safeName = originalName.replace(/\.(png|webp)$/i, ".jpg");
  return new File([blob], safeName, { type: "image/jpeg" });
}

export async function redactPhotoFile(file, { debug = false } = {}) {
  const img = await loadImageFromFile(file);
  const canvas = drawToCanvas(img, 2400);

  const { boxes, offsetX = 0, offsetY = 0 } =
    await detectFacesWithRetries(canvas, debug);

  if (boxes.length === 0) {
    throw new Error("Kein Gesicht sicher erkannt. Das Foto wurde nicht hochgeladen.");
  }

  coverFacesOnCanvas(canvas, boxes, { offsetX, offsetY, debug });
  return canvasToFile(canvas, file.name);
}
