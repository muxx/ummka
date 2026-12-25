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
  exact: string;
  disabled: boolean;
  invalid: boolean;
  onChange: (value: string) => void;
}) {
  const c = ownStatusCopy[language];
  const [plainDate, setPlainDate] = useState(false);
  // A cleared date must keep the independently chosen hour and minute.
  const [date, time = "00:00"] = exact.split("T");
  const [hour, minute] = time.split(":");
  const useTwelve = hourCycle ? hourCycle === "h12" : language === "en";
  return (
    <>
      <div className="own-status-date">
        <label>
          {c.date}
          <input
            type="date"
            ref={(field) => {
              if (field) setPlainDate(field.type === "text");
            }}
            aria-invalid={invalid || undefined}
            aria-describedby={
              [plainDate && id + "-format", invalid && id + "-date-error"]
                .filter(Boolean)
                .join(" ") || undefined
            }
            value={date}
            disabled={disabled}
            onChange={(event) => onChange(`${event.target.value}T${time}`)}
          />
        </label>
        <WindowSelect
          label={c.hours}
          value={hour}
          options={useTwelve ? twelve : military}
          disabled={disabled}
          onChange={(next) => onChange(`${date}T${next}:${minute}`)}
        />
        <WindowSelect
          label={c.minutes}
          value={minute}
          options={minutes}
          disabled={disabled}
          onChange={(next) => onChange(`${date}T${hour}:${next}`)}
        />
      </div>
      {plainDate && <small id={id + "-format"}>{c.dateFormat}</small>}
    </>
  );
}
