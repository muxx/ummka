const dayMillis = 86_400_000;
export type Calendar = {
  formatter: Intl.DateTimeFormat;
  day?: { startedAt: number; endsAt: number; checkedAt: number };
};
const calendars = new Map<string | undefined, Calendar>();

export function statusCalendar(timeZone: string | undefined) {
  let calendar = calendars.get(timeZone);
  if (!calendar) {
    calendar = {
      formatter: new Intl.DateTimeFormat("en-US", {
        year: "numeric",
        month: "numeric",
        day: "numeric",
        timeZone,
      }),
    };
    calendars.set(timeZone, calendar);
  }
  return calendar;
}

export function dayStart(calendar: Calendar, at: number) {
  const { year, month, day } = Object.fromEntries(
    calendar.formatter
      .formatToParts(at)
      .map(({ type, value }) => [type, Number(value)]),
  );
  return Date.UTC(year, month - 1, day);
}

export function statusDay(calendar: Calendar, now: number) {
  const cached = calendar.day;
  if (cached && now >= cached.checkedAt && now < cached.endsAt) return cached;
  const start = dayStart(calendar, now);
  const later = firstInstantOfLocalDate(calendar, start + dayMillis, now);
  calendar.day = { startedAt: start, endsAt: later, checkedAt: now };
  return calendar.day;
}

export function firstInstantOfLocalDate(
  calendar: Calendar,
  day: number,
  now: number,
) {
  let earlier = now;
  let later = day + dayMillis;
  // A civil day can start after midnight when the local clock jumps.
  while (later - earlier > 1) {
    const middle = Math.floor((earlier + later) / 2);
    if (dayStart(calendar, middle) < day) earlier = middle;
    else later = middle;
  }
  return later;
}
