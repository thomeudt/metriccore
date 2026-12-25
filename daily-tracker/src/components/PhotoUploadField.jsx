// src/components/PhotoUploadField.jsx
import React, { useMemo, useState } from "react";

import { redactPhotoFile } from "../utils/faceRedaction";



export default function PhotoUploadField({ date, kind, withApi, authHeaders }) {
  const [status, setStatus] = useState("idle");
  const [previewUrl, setPreviewUrl] = useState(null);
  const [blurOn, setBlurOn] = useState(true);

  const label = useMemo(() => {
    const map = { front: "Front", side: "Side", back: "Back", lat: "Lat" };
    return map[kind] || kind;
  }, [kind]);

  async function onPick(e) {
    const file = e.target.files?.[0];
    if (!file) return;

    setStatus("processing");
    try {
      const redactedBlob = blurOn ? await redactPhotoFile(file) : null;

     // Hard rule: wir schicken NUR redacted hoch (blurOn default true).
      if (!blurOn) {
        setStatus("blocked");
        return;
      }

      const url = URL.createObjectURL(redactedBlob);
      setPreviewUrl(url);

      const fd = new FormData();
      fd.append("date", date);
      fd.append("kind", kind);
      fd.append("redacted", "1");
      fd.append("photo", redactedBlob, `${kind}.jpg`);

      setStatus("uploading");
      const res = await fetch(withApi("/photos/upload"), {
        method: "POST",
        headers: authHeaders(),
        credentials: "include",
        body: fd
      });

      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || "Upload failed");
      }

      setStatus("done");
    } catch (err) {
      console.error(err);
      setStatus("error");
    }
  }

  return (
    <div className="card">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <strong>{label}</strong>
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input
            type="checkbox"
            checked={blurOn}
            onChange={(e) => setBlurOn(e.target.checked)}
          />
          Cover face (required)
        </label>
      </div>

      <input type="file" accept="image/*" onChange={onPick} />

      {status === "blocked" && (
        <div className="warn">
          Upload blocked: Enable face covering to upload.
        </div>
      )}

      {previewUrl && (
        <img
          src={previewUrl}
          alt={`${kind} preview`}
          style={{ width: "100%", borderRadius: 12, marginTop: 8 }}
        />
      )}

      <div className="muted" style={{ marginTop: 6 }}>
        Status: {status}
      </div>
    </div>
  );
}
