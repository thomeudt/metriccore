// src/views/CheckinView.jsx
import React, { useEffect, useMemo, useRef, useState } from "react";
import { todayIso } from "../helpers/todayIso.js";
import { redactPhotoFile } from "../utils/faceRedaction";

const PHOTO_KINDS = [
  { key: "front", label: "Vorderansicht" },
  { key: "side", label: "Seitenansicht" },
  { key: "back", label: "Rückansicht" },
  { key: "lat", label: "Lat" },
];

const FIELDS = [
  { key: "weight_kg", label: "Gewicht (kg)", step: "0.1" },
  { key: "shoulders_cm", label: "Schultern (cm)", step: "0.1" },
  { key: "waist_narrow_cm", label: "Taille (schmal) (cm)", step: "0.1" },
  { key: "navel_cm", label: "Bauchnabel (cm)", step: "0.1" },

  { key: "arm_l_unflexed_cm", label: "Arm links entspannt (cm)", step: "0.1" },
  { key: "arm_r_unflexed_cm", label: "Arm rechts entspannt (cm)", step: "0.1" },
  { key: "arm_l_flexed_cm", label: "Arm links angespannt (cm)", step: "0.1" },
  { key: "arm_r_flexed_cm", label: "Arm rechts angespannt (cm)", step: "0.1" },

  { key: "quad_l_15_cm", label: "Oberschenkel li. 15cm (cm)", step: "0.1" },
  { key: "quad_r_15_cm", label: "Oberschenkel re. 15cm (cm)", step: "0.1" },
  { key: "quad_l_50_cm", label: "Oberschenkel li. 50cm (cm)", step: "0.1" },
  { key: "quad_r_50_cm", label: "Oberschenkel re. 50cm (cm)", step: "0.1" },

  { key: "calf_l_cm", label: "Wade links (cm)", step: "0.1" },
  { key: "calf_r_cm", label: "Wade rechts (cm)", step: "0.1" },
];

function numOrNull(v) {
  if (v === "" || v === null || v === undefined) return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
}

function PrivatePhoto({ item, label, withApi, authHeaders }) {
  const [preview, setPreview] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    let url;
    async function loadPhoto() {
      const response = await fetch(withApi("/" + item.path), {
        headers: authHeaders(),
        credentials: "include",
        signal: controller.signal,
        cache: "no-store",
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setPreview({ item, url });
    }

    loadPhoto().catch(() => {
      if (!controller.signal.aborted) setPreview({ item, url: "" });
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [item, withApi, authHeaders]);

  if (preview?.item !== item) return <div className="home-subtle">Foto wird geladen</div>;
  if (!preview.url) return <div className="home-subtle">Foto konnte nicht geladen werden</div>;
  return <img src={preview.url} alt={label} style={{ width: "100%" }} />;
}

export default function CheckinView({
  withApi,
  authHeaders,
  getJson,
  postJson,
  initialDate,
  onBack,
}) {
  const [date, setDate] = useState(initialDate || todayIso());
  const [status, setStatus] = useState(null);
  const [m, setM] = useState({ date: initialDate || todayIso() });

  const [photoItems, setPhotoItems] = useState([]);
  const inputRefs = useRef({});

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState("");
  const [err, setErr] = useState("");

  const have = useMemo(() => {
    const map = { front: false, side: false, back: false, lat: false };
    (photoItems || []).forEach((p) => {
      if (p?.date === date && Object.prototype.hasOwnProperty.call(map, p.kind)) map[p.kind] = true;
    });
    return map;
  }, [photoItems, date]);

  const photoCount = Object.values(have).filter(Boolean).length;

  async function loadAll() {
    setLoading(true);
    setErr("");
    try {
      const s = await getJson(`/checkin/status?date=${encodeURIComponent(date)}`);
      setStatus(s);

      const mm = await getJson(`/measurements?date=${encodeURIComponent(date)}`);
      setM(mm?.item ? mm.item : { date });

      const pr = await getJson(`/photos?date=${encodeURIComponent(date)}`);
      setPhotoItems(pr?.items || []);
    } catch (e) {
      setErr(String(e?.message || e));
      setStatus(null);
      setPhotoItems([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    // Show loading immediately when switching dates.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date]);

  function setField(k, v) {
    setM((prev) => ({ ...(prev || {}), [k]: v }));
  }

  async function saveMeasurements() {
    setSaving(true);
    setErr("");
    try {
      const payload = { date };
      FIELDS.forEach((f) => (payload[f.key] = numOrNull(m?.[f.key])));
      payload.notes = m?.notes ?? null;

      await postJson("/measurements", payload);
      await loadAll();
    } catch (e) {
      setErr(String(e?.message || e));
    } finally {
      setSaving(false);
    }
  }

  function openPicker(kind) {
    inputRefs.current[kind]?.click();
  }

  async function onPick(kind, file) {
    if (!file) return;
    setUploading(kind);
    setErr("");

    try {
      const redacted = await redactPhotoFile(file);

      const fd = new FormData();
      fd.append("date", date);
      fd.append("kind", kind);
      fd.append("redacted", "1");
      fd.append("photo", redacted);

      const res = await fetch(withApi("/photos/upload"), {
        method: "POST",
        headers: { ...authHeaders() },
        credentials: "include",
        body: fd,
      });

      if (!res.ok) throw new Error(await res.text());

      await loadAll();
    } catch (e) {
      setErr(String(e?.message || e));
    } finally {
      setUploading("");
      if (inputRefs.current[kind]) inputRefs.current[kind].value = "";
    }
  }

  return (
    <div className="actuals-form-section">
      <div className="page-head">
        <h1>Check-in</h1>
        {onBack ? (
          <button className="secondary" type="button" onClick={onBack}>
            Zurück
          </button>
        ) : null}
      </div>

      <div style={{ display: "flex", gap: 12, alignItems: "center", marginBottom: 10 }}>
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span className="muted">Datum</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        {loading ? <div className="muted">Lädt …</div> : null}
      </div>

      {err ? <div className="list-status error">{err}</div> : null}

      {status ? (
        <div className="home-kv" style={{ marginBottom: 12 }}>
          <div className="row">
            <div className="k">Letzte Messung</div>
            <div className="v">{status.last_measurement_date || "k.A."}</div>
          </div>
          <div className="row">
            <div className="k">Messwerte</div>
            <div className="v">{status.measurements?.exists ? "gespeichert" : "fehlt"}</div>
          </div>
          <div className="row">
            <div className="k">Fotos</div>
            <div className="v">{photoCount}/4</div>
          </div>
        </div>
      ) : null}

      <div className="home-card">
        <div className="home-card-head">
          <h3>Messwerte</h3>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10, alignItems: "end" }}>
          {FIELDS.map((f) => (
            <label key={f.key} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span className="home-subtle">{f.label}</span>
              <input
                type="number" inputMode="decimal"
                step={f.step}
                value={m?.[f.key] ?? ""}
                onChange={(e) => setField(f.key, e.target.value)}
                placeholder="—"
              />
            </label>
          ))}

          <label style={{ gridColumn: "1 / -1", display: "flex", flexDirection: "column", gap: 4 }}>
            <span className="home-subtle">Notizen</span>
            <textarea rows={3} value={m?.notes ?? ""} onChange={(e) => setField("notes", e.target.value)} />
          </label>
        </div>

        <div className="action-button-container" style={{ marginTop: 12 }}>
          <button className="primary" type="button" onClick={saveMeasurements} disabled={saving}>
            {saving ? "Speichert …" : "Messwerte speichern"}
          </button>
        </div>
      </div>

      <div className="home-card" style={{ marginTop: 12 }}>
        <div className="home-card-head">
          <h3>Fotos</h3>
          <div className="home-subtle">
            Fotos werden vor dem Hochladen im Browser unkenntlich gemacht.
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10 }}>
          {PHOTO_KINDS.map((k) => {
            const item = photoItems.find((photo) => photo.kind === k.key && photo.date === date);

            return (
              <div
                key={k.key}
                className="photo-slot"
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                  <strong>{k.label}</strong>
                  <span className="home-subtle">{have[k.key] ? "gespeichert" : "fehlt"}</span>
                </div>

                <div style={{ marginTop: 8 }}>
                  {item ? (
                    <PrivatePhoto item={item} label={k.label} withApi={withApi} authHeaders={authHeaders} />
                  ) : (
                    <div className="home-subtle" style={{ padding: "12px 0" }}>
                      Noch kein Bild
                    </div>
                  )}
                </div>

                <input
                  ref={(el) => (inputRefs.current[k.key] = el)}
                  type="file"
                  accept="image/*"
                  style={{ display: "none" }}
                  onChange={(e) => onPick(k.key, e.target.files?.[0])}
                />

                <div className="action-button-container" style={{ marginTop: 10 }}>
                  <button
                    className="secondary"
                    type="button"
                    onClick={() => openPicker(k.key)}
                    disabled={uploading === k.key}
                  >
                    {uploading === k.key ? "Wird hochgeladen …" : "Foto hochladen"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

    </div>
  );
}
