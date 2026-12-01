import { expect, test } from "vitest";
import { profileLocalClock } from "./profile-local-time.ts";

test("shows the confirmed zone in the reader's format with a fractional difference", () => {
  const now = Date.parse("2026-11-30T13:31:00Z");
  expect(
    profileLocalClock("ru", "Asia/Kathmandu", "Europe/Moscow", "h23")(now),
  ).toEqual({
    clock: "19:16",
    difference: "+2 ч 45 мин",
  });
  const english = profileLocalClock(
    "en",
    "Asia/Kathmandu",
    "Europe/Moscow",
    "h12",
  )(now);
  expect(english.clock.replace(/\s/gu, " ")).toBe("7:16 PM");
  expect(english.difference).toBe("+2 h 45 min");
});

test("compares the two offsets for the displayed instant, including DST", () => {
  const format = profileLocalClock("en", "America/New_York", "UTC", "h23");
  expect(format(Date.parse("2026-11-30T13:31:00Z")).difference).toBe("−5 h");
  expect(format(Date.parse("2026-07-01T13:31:00Z")).difference).toBe("−4 h");
  expect(
    profileLocalClock(
      "en",
      "Etc/UTC",
      "UTC",
    )(Date.parse("2026-07-01T13:31:00Z")).difference,
  ).toBeUndefined();
});
