// src/BodyMeasurementsSection.jsx
import React from "react";

function BodyMeasurementsSection({ body = {}, onNestedChange }) {
  return (
    <section className="form-section">
      <details className="more">
        <summary>Körpermaße (optional)
        </summary>

        <div className="form-grid" style={{ marginTop: 12 }}>
          <div className="form-group">
            <label>Oberarm L entspannt (cm)</label>
            <input
              type="number" inputMode="decimal"
              step="0.1"
              value={body.arms_unflexed_L_cm ?? 0}
              onChange={(e) =>
                onNestedChange(
                  ["body", "arms_unflexed_L_cm"],
                  parseFloat(e.target.value || 0)
                )
              }
            />
          </div>
          <div className="form-group">
            <label>Oberarm R entspannt (cm)</label>
            <input
              type="number" inputMode="decimal"
              step="0.1"
              value={body.arms_unflexed_R_cm ?? 0}
              onChange={(e) =>
                onNestedChange(
                  ["body", "arms_unflexed_R_cm"],
                  parseFloat(e.target.value || 0)
                )
              }
            />
          </div>

          <div className="form-group">
            <label>Oberarm L angespannt (cm)</label>
            <input
              type="number" inputMode="decimal"
              step="0.1"
              value={body.arms_flexed_L_cm ?? 0}
              onChange={(e) =>
                onNestedChange(
                  ["body", "arms_flexed_L_cm"],
                  parseFloat(e.target.value || 0)
                )
              }
            />
          </div>
          <div className="form-group">
            <label>Oberarm R angespannt (cm)</label>
            <input
              type="number" inputMode="decimal"
              step="0.1"
              value={body.arms_flexed_R_cm ?? 0}
              onChange={(e) =>
                onNestedChange(
                  ["body", "arms_flexed_R_cm"],
                  parseFloat(e.target.value || 0)
                )
              }
            />
          </div>

          <div className="form-group">
            <label>Wade L (cm)</label>
            <input
              type="number" inputMode="decimal"
              step="0.1"
              value={body.calves_L_cm ?? 0}
              onChange={(e) =>
                onNestedChange(
                  ["body", "calves_L_cm"],
                  parseFloat(e.target.value || 0)
                )
              }
            />
          </div>
          <div className="form-group">
            <label>Wade R (cm)</label>
            <input
              type="number" inputMode="decimal"
              step="0.1"
              value={body.calves_R_cm ?? 0}
              onChange={(e) =>
                onNestedChange(
                  ["body", "calves_R_cm"],
                  parseFloat(e.target.value || 0)
                )
              }
            />
          </div>

          <div className="form-group">
            <label>Quad 15cm L (cm)</label>
            <input
              type="number" inputMode="decimal"
              step="0.1"
              value={body.quads_15cm_L_cm ?? 0}
              onChange={(e) =>
                onNestedChange(
                  ["body", "quads_15cm_L_cm"],
                  parseFloat(e.target.value || 0)
                )
              }
            />
          </div>
          <div className="form-group">
            <label>Quad 15cm R (cm)</label>
            <input
              type="number" inputMode="decimal"
              step="0.1"
              value={body.quads_15cm_R_cm ?? 0}
              onChange={(e) =>
                onNestedChange(
                  ["body", "quads_15cm_R_cm"],
                  parseFloat(e.target.value || 0)
                )
              }
            />
          </div>

          <div className="form-group">
            <label>Quad 50% L (cm)</label>
            <input
              type="number" inputMode="decimal"
              step="0.1"
              value={body.quads_50_L_cm ?? 0}
              onChange={(e) =>
                onNestedChange(
                  ["body", "quads_50_L_cm"],
                  parseFloat(e.target.value || 0)
                )
              }
            />
          </div>
          <div className="form-group">
            <label>Quad 50% R (cm)</label>
            <input
              type="number" inputMode="decimal"
              step="0.1"
              value={body.quads_50_R_cm ?? 0}
              onChange={(e) =>
                onNestedChange(
                  ["body", "quads_50_R_cm"],
                  parseFloat(e.target.value || 0)
                )
              }
            />
          </div>

          <div className="form-group">
            <label>Schultern (cm)</label>
            <input
              type="number" inputMode="decimal"
              step="0.1"
              value={body.shoulders_cm ?? 0}
              onChange={(e) =>
                onNestedChange(
                  ["body", "shoulders_cm"],
                  parseFloat(e.target.value || 0)
                )
              }
            />
          </div>
          <div className="form-group">
            <label>Taille (cm)</label>
            <input
              type="number" inputMode="decimal"
              step="0.1"
              value={body.waist_cm ?? 0}
              onChange={(e) =>
                onNestedChange(
                  ["body", "waist_cm"],
                  parseFloat(e.target.value || 0)
                )
              }
            />
          </div>
          <div className="form-group">
            <label>Nabel (cm)</label>
            <input
              type="number" inputMode="decimal"
              step="0.1"
              value={body.navel_cm ?? 0}
              onChange={(e) =>
                onNestedChange(
                  ["body", "navel_cm"],
                  parseFloat(e.target.value || 0)
                )
              }
            />
          </div>
        </div>
      </details>
    </section>
  );
}

export default BodyMeasurementsSection;
