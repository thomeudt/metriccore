// src/NutritionSection.jsx
import React from "react";
import { FiCpu } from "react-icons/fi";

function NutritionSection({ nutrition, onNestedChange, onEstimateMacros, isEstimatingMacros, nutritionEstimateAvailable }) {
  if (!nutrition) return null;

  return (
    <section className="form-section">
      <h2>Ernährung</h2>
      <div className="form-grid">
        <div className="form-group">
          <label>Frühstück</label>
          <textarea
            rows="2"
            value={nutrition.breakfast_desc}
            onChange={(e) =>
              onNestedChange(["nutrition", "breakfast_desc"], e.target.value)
            }
          />
        </div>
        <div className="form-group">
          <label>Mittagessen</label>
          <textarea
            rows="2"
            value={nutrition.lunch_desc}
            onChange={(e) =>
              onNestedChange(["nutrition", "lunch_desc"], e.target.value)
            }
          />
        </div>
        <div className="form-group">
          <label>Abendessen</label>
          <textarea
            rows="2"
            value={nutrition.dinner_desc}
            onChange={(e) =>
              onNestedChange(["nutrition", "dinner_desc"], e.target.value)
            }
          />
        </div>
        <div className="form-group">
          <label>Snacks / Sonstiges</label>
          <textarea
            rows="2"
            value={nutrition.snacks_desc}
            onChange={(e) =>
              onNestedChange(["nutrition", "snacks_desc"], e.target.value)
            }
          />
        </div>
      </div>

      <div className="form-grid" style={{ marginTop: "12px" }}>
        <div className="form-group">
          <label>Protein (g)</label>
          <input
            type="number" inputMode="decimal"
            step="1"
            value={nutrition.totals_P_g}
            onChange={(e) =>
              onNestedChange(
                ["nutrition", "totals_P_g"],
                parseFloat(e.target.value || 0)
              )
            }
          />
        </div>
        <div className="form-group">
          <label>Kohlenhydrate (g)</label>
          <input
            type="number" inputMode="decimal"
            step="1"
            value={nutrition.totals_C_g}
            onChange={(e) =>
              onNestedChange(
                ["nutrition", "totals_C_g"],
                parseFloat(e.target.value || 0)
              )
            }
          />
        </div>
        <div className="form-group">
          <label>Fett (g)</label>
          <input
            type="number" inputMode="decimal"
            step="1"
            value={nutrition.totals_F_g}
            onChange={(e) =>
              onNestedChange(
                ["nutrition", "totals_F_g"],
                parseFloat(e.target.value || 0)
              )
            }
          />
        </div>
        <div className="form-group">
          <label>Energie (kcal, optional)</label>
          <input
            type="number" inputMode="decimal"
            step="1"
            value={nutrition.totals_kcal || ""}
            onChange={(e) =>
              onNestedChange(
                ["nutrition", "totals_kcal"],
                e.target.value === ""
                  ? null
                  : parseFloat(e.target.value || 0)
              )
            }
          />
        </div>
        {nutritionEstimateAvailable ? <div className="estimate span-all">
          <button
            type="button"
            className="mc-btn-estimate"
            onClick={onEstimateMacros}
            disabled={!!isEstimatingMacros}
          >
            <span className="mc-btn-estimate-icon"><FiCpu /></span>
            <span>{isEstimatingMacros ? "Makros werden geschätzt …" : "Makros schätzen"}</span>
            {isEstimatingMacros ? <span className="mc-spinner" aria-hidden="true" /> : null}
          </button>

          <small className="hint-text">
            Geschätzt wird aus den Textfeldern oben. Prüfe die Werte danach kurz.
          </small>
        </div> : null}

      </div>
    </section>
  );
}

export default NutritionSection;
