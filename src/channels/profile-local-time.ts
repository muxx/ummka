import type { EntryLanguage } from "../entry/language.ts";
import { timezoneOffsetReader } from "../mattermost/search-timezone.ts";

export const profileTimeCopy = {
  en: {
    title: "Local time",
    difference: "Difference from your time",
    hour: "h",
    minute: "min",
  },
  ru: {
    title: "Местное время",
    difference: "Разница с вашим временем",
    hour: "ч",
    minute: "мин",
  },
};

export function profileLocalClock(
  locale: EntryLanguage,
  timeZone: string,
  readerZone?: string,
  hourCycle?: Intl.DateTimeFormatOptions["hourCycle"],
) {
  const clock = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    hourCycle,
  });
  const profileOffset = timezoneOffsetReader(timeZone);
  const readerOffset = timezoneOffsetReader(
    readerZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const text = profileTimeCopy[locale];
  return (now: number) => {
    const minutes = Math.round((profileOffset(now) - readerOffset(now)) / 60);
    const hours = Math.floor(Math.abs(minutes) / 60);
    const remainder = Math.abs(minutes) % 60;
    const parts = [
      hours && `${hours} ${text.hour}`,
      remainder && `${remainder} ${text.minute}`,
    ].filter(Boolean);
    return {
      clock: clock.format(now),
      difference: minutes
        ? `${minutes < 0 ? "−" : "+"}${parts.join(" ")}`
        : undefined,
    };
  };
}
