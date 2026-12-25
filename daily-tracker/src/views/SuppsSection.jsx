// src/SuppsSection.jsx
import React from "react";

function SuppsSection({ supps = {}, onNestedChange }) {
  return (
    <section className="form-section">
      <h2>Supplements</h2>
      <div className="form-grid">
        <div className="form-group">
          <label>Kreatin genommen?</label>
          <select
            value={supps.creatin_taken ? "yes" : "no"}
            onChange={(e) =>
              onNestedChange(
                ["supps", "creatin_taken"],
                e.target.value === "yes"
              )
            }
          >
            <option value="no">Nein</option>
            <option value="yes">Ja</option>
          </select>
        </div>
        {/* weitere Felder koennen hier spaeter ergaenzt werden */}
      </div>
    </section>
  );
}

export default SuppsSection;
