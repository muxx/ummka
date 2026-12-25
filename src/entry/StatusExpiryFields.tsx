import { useState } from "react";
import { WindowSelect } from "../controls/WindowSelect.tsx";
import type { EntryLanguage } from "./language.ts";
import { ownStatusCopy } from "./own-status-copy.ts";

function choices(count: number, twelveHour = false) {
  return Array.from({ length: count }, (_, n) => {
    const value = String(n).padStart(2, "0");
    const label = twelveHour
      ? `${n % 12 || 12} ${n < 12 ? "AM" : "PM"}`
      : value;
    return { value, label };
  });
}
const minutes = choices(60);
const military = choices(24);
const twelve = choices(24, true);

export type ExpiryParts = { date: string; hour: string; minute: string };

// Split only a formatted instant. The fallback input may contain arbitrary text.
export function expiryParts(value = ""): ExpiryParts {
  return {
    date: value.slice(0, 10),
    hour: value.slice(11, 13) || "00",
    minute: value.slice(14, 16) || "00",
  };
}

export function StatusExpiryFields({
  language,
  hourCycle,
  id,
  exact,
  disabled,
  invalid,
  onChange,
}: {
  language: EntryLanguage;
  hourCycle?: "h12" | "h23";
  id: string;
  exact: ExpiryParts;
  disabled: boolean;
  invalid: boolean;
  onChange: (value: ExpiryParts) => void;
}) {
  const c = ownStatusCopy[language];
  const [plainDate, setPlainDate] = useState(false);
  // A cleared date must keep the independently chosen hour and minute.
  const { date, hour, minute } = exact;
  const error = invalid ? id + "-date-error" : undefined;
  const useTwelve = hourCycle ? hourCycle === "h12" : language === "en";
  return (
    <>
      <div className="own-status-date">
        <label>
          {c.date}
          <input
            type={plainDate ? "text" : "date"}
            ref={(field) => {
              if (field) setPlainDate(field.type === "text");
            }}
            aria-invalid={invalid || undefined}
            aria-describedby={
              [plainDate && id + "-format", error].filter(Boolean).join(" ") ||
              undefined
            }
            value={date}
            disabled={disabled}
            onChange={(event) =>
              onChange({ ...exact, date: event.target.value })
            }
          />
        </label>
        <WindowSelect
          label={c.hours}
          invalid={invalid}
          describedBy={error}
          value={hour}
          options={useTwelve ? twelve : military}
          disabled={disabled}
          onChange={(next) => onChange({ ...exact, hour: next })}
        />
        <WindowSelect
          label={c.minutes}
          invalid={invalid}
          describedBy={error}
          value={minute}
          options={minutes}
          disabled={disabled}
          onChange={(next) => onChange({ ...exact, minute: next })}
        />
      </div>
      {plainDate && <small id={id + "-format"}>{c.dateFormat}</small>}
    </>
  );
}
