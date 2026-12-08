import type { StatusDuration } from "../mattermost/own-custom-status.ts";
import { createSchedulingCalendar } from "../mattermost/scheduling-calendar.ts";
import {
  dayStart,
  firstInstantOfLocalDate,
  statusCalendar,
} from "../mattermost/status-calendar.ts";
import type { EntryLanguage } from "./language.ts";

export function customStatusExpiry(
  duration: StatusDuration,
  now: number,
  timeZone: string,
  language: EntryLanguage,
  exact: string,
): number | undefined {
  const minute = 60_000;
  switch (duration) {
    case "":
      return undefined;
    case "thirty_minutes":
      return (Math.floor(now / minute) + 30) * minute;
    case "one_hour":
      return (Math.floor(now / minute) + 60) * minute;
    case "four_hours":
      return (Math.floor(now / minute) + 240) * minute;
  }

  if (duration === "date_and_time") {
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(exact);
    if (!match) return undefined;
    const [, year, month, day, hour, minutes] = match.map(Number);
    const resolved = createSchedulingCalendar(timeZone).resolve(
      { year, month, day, hour, minute: minutes },
      now,
    );
    if (resolved.kind === "ambiguous")
      return resolved.instants.find((item) => item.scheduledAt > now)
        ?.scheduledAt;
    return resolved.kind === "ready" ? resolved.instant.scheduledAt : undefined;
  }
  const zone = statusCalendar(timeZone);
  const dayMillis = 86_400_000;
  let day = dayStart(zone, now) + dayMillis;
  if (duration === "this_week") {
    const first = language === "ru" ? 1 : 0;
    day += ((first - new Date(day).getUTCDay() + 7) % 7) * dayMillis;
  }
  const boundary = firstInstantOfLocalDate(zone, day, now);
  return duration === "this_week" ? boundary - 1 : boundary;
}

export function customStatusDateInput(at: number, timeZone: string) {
  const restored = createSchedulingCalendar(timeZone).restore(at);
  if (!restored) throw RangeError("Invalid status expiry instant.");
  const { year, month, day, hour, minute } = restored.value;
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}`;
}

export function nextCustomStatusDate(now: number, timeZone: string) {
  const next = createSchedulingCalendar(timeZone).initialReminderTime(now);
  if (!next) throw RangeError("Invalid status expiry instant.");
  return customStatusDateInput(next.targetTime * 1000, timeZone);
}
