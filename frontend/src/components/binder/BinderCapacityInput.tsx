import { useState } from 'react';

interface Props {
  value: number;
  onChange: (cards: number) => void;
}

/**
 * The "Other" binder size. Counts as soon as it reads as a whole number, so a
 * close that never blurs the field still sees it; a blank or half-typed value
 * is left alone until blur settles it.
 */
export function BinderCapacityInput({ value, onChange }: Props) {
  // Raw text, so the field can go blank mid-edit. Resynced during render when
  // the size changes for a reason other than typing.
  const [text, setText] = useState(String(value));
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    if (Number(text) !== value) setText(String(value));
  }
  return (
    <input
      type="number"
      inputMode="numeric"
      min={1}
      max={100000}
      step={1}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const cards = Number(e.target.value);
        if (Number.isInteger(cards) && cards > 0) onChange(cards);
      }}
      onBlur={() => {
        // Not parseInt, which reads "1e3" as 1.
        const cards = Math.floor(Number(text));
        const next = Number.isFinite(cards) && cards > 0 ? cards : 1;
        onChange(next);
        setText(String(next));
      }}
      enterKeyHint="done"
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
      aria-label="Capacity in cards"
      className="rule-number-input"
    />
  );
}
