import { useState } from "react";
import { NumberInput } from "@/components/controls/NumberInput.js";

export function AppearanceFontSizeInput({
  value,
  min,
  max,
  ariaLabel,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  ariaLabel: string;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  const commit = () => {
    const parsed = draft.trim() === "" ? Number.NaN : Number(draft);
    const next = Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.round(parsed))) : value;
    setDraft(String(next));
    if (next !== value) onChange(next);
  };
  return (
    <NumberInput
      unit="px"
      wrapperClassName="w-24 shrink-0"
      min={min}
      max={max}
      step={1}
      value={draft}
      aria-label={ariaLabel}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          event.preventDefault();
          setDraft(String(value));
        }
      }}
      className="text-right"
    />
  );
}
