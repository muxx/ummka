import { useLayoutEffect, useRef, useState } from "react";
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
  today,
  exact,
  disabled,
  invalid,
  onChange,
}: {
  language: EntryLanguage;
  hourCycle?: "h12" | "h23";
  id: string;
  today: string;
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
  const [editingDate, setEditingDate] = useState(false);
  const reveal = useRef(false);
  const warning = useRef<HTMLSpanElement>(null);
  const day = useRef<HTMLDivElement>(null);
  function change(next: ExpiryParts) {
    const changedDate = next.date !== date;
    if (!changedDate && next.hour === hour && next.minute === minute) return;
    setEditingDate(changedDate);
    reveal.current = true;
    onChange(next);
  }
  useLayoutEffect(() => {
    if (!reveal.current) return;
    reveal.current = false;
    if (!warning.current) return;
    const field = day.current;
    if (editingDate && field) {
      // A software keyboard can leave room only for the input.
      const area = field.closest(".modal-scroll");
      const target =
        area && field.offsetHeight > area.clientHeight + 1
          ? field.querySelector("input")
          : field;
      target?.scrollIntoView({ block: "nearest" });
    } else {
      const row = warning.current.parentElement;
      const area = row?.closest(".modal-scroll");
      // When the whole group cannot fit, keep both buttons above the
      // warning. Scrolling to the warning alone can hide the focused time.
      if (row && area && row.offsetHeight > area.clientHeight)
        row.querySelector("button")?.scrollIntoView({ block: "start" });
      else row?.scrollIntoView({ block: "nearest" });
    }
  });
  const problem = invalid && (
    <span
      ref={warning}
      className={editingDate ? "own-status-date-error" : "window-form-error"}
      role="status"
      id={error}
    >
      {c.badDate}
    </span>
  );
  const useTwelve = hourCycle ? hourCycle === "h12" : language === "en";
  return (
    <div className="own-status-date">
      <div className="own-status-calendar">
        <div className="own-status-day" ref={day}>
          <div>
            <label htmlFor={id + "-day"}>{c.date}</label>
            {editingDate && problem}
          </div>
          <input
            id={id + "-day"}
            type={plainDate ? "text" : "date"}
            min={plainDate ? undefined : today}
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
            onChange={(event) => change({ ...exact, date: event.target.value })}
          />
        </div>
        {plainDate && <small id={id + "-format"}>{c.dateFormat}</small>}
      </div>
      <div className="own-status-time">
        <WindowSelect
          label={c.hours}
          invalid={invalid}
          describedBy={error}
          value={hour}
          options={useTwelve ? twelve : military}
          disabled={disabled}
          onChange={(next) => change({ ...exact, hour: next })}
        />
        <WindowSelect
          label={c.minutes}
          invalid={invalid}
          describedBy={error}
          value={minute}
          options={minutes}
          disabled={disabled}
          onChange={(next) => change({ ...exact, minute: next })}
        />
        {!editingDate && problem}
      </div>
    </div>
  );
}
