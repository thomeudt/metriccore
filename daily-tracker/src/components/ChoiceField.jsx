// Haeufige Antworten als Tasten, alles andere als freier Text
import React, { useId, useState } from "react";

export default function ChoiceField({ label, options, value, onChange, allowText = true }) {
  const id = useId();
  const isCustom = !!value && !options.includes(value);
  const [isOpen, setIsOpen] = useState(false);
  const showText = allowText && (isOpen || isCustom);

  return (
    <div className="form-group span-all" role="group" aria-labelledby={id}>
      <span className="group-label" id={id}>{label}</span>
      <div className="segmented">
        {options.map((o) => (
          <button key={o} type="button" className="segment" aria-pressed={!showText && value === o} onClick={() => { setIsOpen(false); onChange(value === o ? undefined : o); }}>{o}</button>
        ))}
        {allowText ? (
          <button type="button" className="segment" aria-pressed={showText} onClick={() => setIsOpen(!showText)}>anders</button>
        ) : null}
      </div>
      {showText ? (
        <input type="text" maxLength={500} aria-label={`${label}, eigene Angabe`} value={isCustom ? value : ""} autoFocus={isOpen}
          onChange={(e) => onChange(e.target.value || undefined)} />
      ) : null}
    </div>
  );
}
