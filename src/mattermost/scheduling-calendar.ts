import { isMattermostTime } from "./model-fields.ts";
import { timezoneOffsetReader } from "./search-timezone.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HALF_HOUR = 30 * MINUTE;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const DATE_LIMIT = 8_640_000_000_000_000;

export type SchedulingDateTime = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
};

type SchedulingInstant = {
  scheduledAt: number;
  offsetSeconds: number;
};

type Resolution =
  | { kind: "ready"; instant: SchedulingInstant }
  | { kind: "ambiguous"; instants: SchedulingInstant[] }
  | { kind: "gap" | "past" | "invalid" };

type Preset = {
  kind: "tomorrow" | "monday" | "recent";
  instant: SchedulingInstant;
};

type RecentSchedule = {
  scheduledAt: number;
  updatedAt: number;
};

function reminderInstant({ scheduledAt, offsetSeconds }: SchedulingInstant) {
  return { targetTime: scheduledAt / SECOND, offsetSeconds };
}

function startOfDay(wall: number) {
  return Math.floor(wall / DAY) * DAY;
}

function validTime(at: number): boolean {
  return isMattermostTime(at, 0) && at <= DATE_LIMIT - DAY;
}

// Use a UTC Date only as a coordinate system for Gregorian calendar arithmetic.
function wallTime(value: SchedulingDateTime): number | undefined {
  const { year, month, day, hour, minute } = value;
  if (![year, month, day, hour, minute].every(Number.isInteger) || year < 1)
    return undefined;
  const coordinate = new Date(0);
  coordinate.setUTCFullYear(year, month - 1, day);
  coordinate.setUTCHours(hour, minute);
  if (
    coordinate.getUTCFullYear() !== year ||
    coordinate.getUTCMonth() + 1 !== month ||
    coordinate.getUTCDate() !== day ||
    coordinate.getUTCHours() !== hour ||
    coordinate.getUTCMinutes() !== minute ||
    Math.abs(coordinate.valueOf()) > DATE_LIMIT - DAY
  )
    return undefined;
  return coordinate.valueOf();
}

function calendarFields(at: number): SchedulingDateTime {
  const day = new Date(at);
  return {
    year: day.getUTCFullYear(),
    month: day.getUTCMonth() + 1,
    day: day.getUTCDate(),
    hour: day.getUTCHours(),
    minute: day.getUTCMinutes(),
  };
}

export function createSchedulingCalendar(timeZone: string) {
  const offsetAt = timezoneOffsetReader(timeZone);

  function possibleInstants(wall: number) {
    // Every possible modern offset puts the instant within this window. Probe
    // both sides of the civil-date transition, including partial-hour changes.
    const before = offsetAt(wall - DAY);
    const after = offsetAt(wall + DAY);
    const offsets = before === after ? [before] : [before, after];
    const instants = offsets
      .map((offsetSeconds) => ({
        offsetSeconds,
        scheduledAt: wall - offsetSeconds * SECOND,
      }))
      .filter(
        ({ scheduledAt, offsetSeconds }) =>
          offsetAt(scheduledAt) === offsetSeconds,
      )
      .sort((a, b) => a.scheduledAt - b.scheduledAt);
    return { before, instants };
  }

  function resolve(
    value: SchedulingDateTime,
    now: number,
    chosenAt?: number,
  ): Resolution {
    const wall = wallTime(value);
    if (wall === undefined || !validTime(now)) return { kind: "invalid" };
    if (wall + DAY <= now) return { kind: "past" };

    if (chosenAt !== undefined && validTime(chosenAt)) {
      const offsetSeconds = offsetAt(chosenAt);
      const chosenWall = chosenAt + offsetSeconds * SECOND;
      if (Math.floor(chosenWall / MINUTE) * MINUTE === wall) {
        return chosenAt > now
          ? { kind: "ready", instant: { scheduledAt: chosenAt, offsetSeconds } }
          : { kind: "past" };
      }
    }

    const { instants } = possibleInstants(wall);
    if (!instants.length) return { kind: "gap" };
    if (instants.every(({ scheduledAt }) => scheduledAt <= now))
      return { kind: "past" };
    if (instants.length > 1) return { kind: "ambiguous", instants };
    return { kind: "ready", instant: instants[0] };
  }

  function restore(scheduledAt: number) {
    if (!validTime(scheduledAt)) return null;
    return {
      value: calendarFields(scheduledAt + offsetAt(scheduledAt) * SECOND),
      chosenAt: scheduledAt,
    };
  }

  function resolveMorning(today: number, days: number, now: number) {
    return resolve(calendarFields(today + days * DAY + 9 * HOUR), now);
  }

  function reminderAfter(minutes: 30 | 60 | 120, nowMs: number) {
    const scheduledAt = nowMs + minutes * MINUTE;
    return validTime(nowMs) && validTime(scheduledAt)
      ? Math.round(scheduledAt / SECOND)
      : null;
  }

  function reminderTomorrow(nowMs: number) {
    if (!validTime(nowMs)) return null;
    const today = startOfDay(nowMs + offsetAt(nowMs) * SECOND);
    const result = resolveMorning(today, 1, nowMs);
    return result.kind === "ready" ? reminderInstant(result.instant) : null;
  }

  function initialReminderTime(nowMs: number) {
    if (!validTime(nowMs)) return null;

    // A clock change can make an earlier wall label the next instant.
    // Check both offset grids over the next hour and keep the first valid mark.
    let first = Infinity;
    for (const offset of new Set([offsetAt(nowMs), offsetAt(nowMs + HOUR)])) {
      const local = nowMs + offset * SECOND;
      const next =
        (Math.floor(local / HALF_HOUR) + 1) * HALF_HOUR - offset * SECOND;
      for (const at of [next, next + HALF_HOUR]) {
        if (at < first && offsetAt(at) === offset) first = at;
      }
    }
    const selection = restore(first);
    return (
      selection && {
        value: selection.value,
        targetTime: selection.chosenAt / SECOND,
      }
    );
  }

  function resolveReminder(
    value: SchedulingDateTime,
    nowMs: number,
    // The chosen occurrence is the same Unix seconds value the signed write accepts.
    chosenTargetTime?: number,
  ) {
    const chosenAt =
      chosenTargetTime === undefined ? undefined : chosenTargetTime * SECOND;
    if (
      chosenAt !== undefined &&
      (!isMattermostTime(chosenTargetTime, 1) || !validTime(chosenAt))
    )
      return { kind: "invalid" } as const;
    const result = resolve(value, nowMs, chosenAt);
    if (result.kind === "ready")
      return {
        kind: "ready",
        instant: reminderInstant(result.instant),
      } as const;
    if (result.kind === "ambiguous")
      return {
        kind: "ambiguous",
        instants: result.instants.map(reminderInstant),
      } as const;
    return result;
  }

  function presets(now: number, recent?: RecentSchedule): Preset[] {
    if (!validTime(now)) return [];
    const ownOffset = offsetAt(now);
    const localNow = now + ownOffset * SECOND;
    const today = startOfDay(localNow);
    const nextMonday = (8 - new Date(today).getUTCDay()) % 7 || 7;
    const options: Preset[] = [];
    const addPreset = (days: number, kind: "tomorrow" | "monday") => {
      const option = resolveMorning(today, days, now);
      if (option.kind === "ready")
        options.push({ kind, instant: option.instant });
    };
    addPreset(1, "tomorrow");
    if (nextMonday !== 1) addPreset(nextMonday, "monday");

    if (
      !recent ||
      !validTime(recent.scheduledAt) ||
      !isMattermostTime(recent.updatedAt, 1) ||
      recent.scheduledAt <= now ||
      recent.updatedAt > now ||
      options.some(({ instant }) => instant.scheduledAt === recent.scheduledAt)
    )
      return options;

    // WebApp compares against the same local time thirty calendar days ago.
    const cutoffWall = localNow - 30 * DAY;
    const { before, instants } = possibleInstants(cutoffWall);
    // At a fold keep the offset implied by the current clock, as WebApp does.
    // At a gap the earlier offset moves the cutoff forward by the gap duration.
    const cutoff =
      instants.length > 1
        ? cutoffWall - offsetAt(cutoffWall - ownOffset * SECOND) * SECOND
        : (instants[0]?.scheduledAt ?? cutoffWall - before * SECOND);
    if (recent.updatedAt >= cutoff) {
      options.push({
        kind: "recent",
        instant: {
          scheduledAt: recent.scheduledAt,
          offsetSeconds: offsetAt(recent.scheduledAt),
        },
      });
    }
    return options;
  }

  function recipientTime(scheduledAt: number, recipientZone?: string) {
    if (!recipientZone || !validTime(scheduledAt)) return null;
    const recipientWall =
      scheduledAt + timezoneOffsetReader(recipientZone)(scheduledAt) * SECOND;
    const ownWall = scheduledAt + offsetAt(scheduledAt) * SECOND;
    return {
      value: calendarFields(recipientWall),
      otherDate: Math.floor(recipientWall / DAY) !== Math.floor(ownWall / DAY),
    };
  }

  return {
    timeZone,
    resolve,
    restore,
    presets,
    recipientTime,
    reminderAfter,
    reminderTomorrow,
    initialReminderTime,
    resolveReminder,
  };
}

export async function readSchedulingCalendar(
  account: { readSearchTimezone(signal?: AbortSignal): Promise<string> },
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const timeZone = await account.readSearchTimezone(signal);
  signal?.throwIfAborted();
  return createSchedulingCalendar(timeZone);
}
