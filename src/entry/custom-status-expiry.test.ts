import { expect, test, vi } from "vitest";
import {
  customStatusDateInput,
  customStatusExpiry,
  nextCustomStatusDate,
} from "./custom-status-expiry.ts";

test("uses the account clock across a DST change and preserves the exact date input", () => {
  const zone = "America/New_York";
  const now = Date.parse("2026-03-08T05:30:00Z");
  expect(customStatusExpiry("today", now, zone, "en", "")).toBe(
    Date.parse("2026-03-09T04:00:00Z"),
  );
  expect(
    customStatusExpiry("date_and_time", now, zone, "en", "2026-03-08T02:30"),
  ).toBeUndefined();
  const exact = Date.parse("2026-03-08T14:00:00Z");
  const field = customStatusDateInput(exact, zone);
  expect(field).toBe("2026-03-08T10:00");
  expect(customStatusExpiry("date_and_time", now, zone, "en", field)).toBe(
    exact,
  );
});
test("counts fixed durations from this minute and resolves the locale's week end", () => {
  const now = Date.parse("2026-12-08T11:02:46Z");
  expect(customStatusExpiry("thirty_minutes", now, "UTC", "ru", "")).toBe(
    Date.parse("2026-12-08T11:32:00Z"),
  );
  expect(customStatusExpiry("this_week", now, "UTC", "ru", "")).toBe(
    Date.parse("2026-12-13T23:59:59.999Z"),
  );
  expect(customStatusExpiry("this_week", now, "UTC", "en", "")).toBe(
    Date.parse("2026-12-12T23:59:59.999Z"),
  );
});

test("seeds the account's next half hour in quarter-hour zones and across clock changes", () => {
  expect(
    nextCustomStatusDate(Date.parse("2026-12-08T06:35:00Z"), "Asia/Kathmandu"),
  ).toBe("2026-12-08T12:30");
  expect(
    nextCustomStatusDate(
      Date.parse("2026-03-08T06:59:59Z"),
      "America/New_York",
    ),
  ).toBe("2026-03-08T03:00");
});

test("seeds, restores and describes an expiry with the WebView floor's Intl options", () => {
  const format = Intl.DateTimeFormat;
  const guard = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(
    new Proxy(format, {
      construct(target, args) {
        if (args[1]?.timeZoneName === "longOffset")
          throw new RangeError("Unsupported time zone name");
        return Reflect.construct(target, args);
      },
    }),
  );
  const parts = vi
    .spyOn(format.prototype, "formatToParts")
    .mockImplementation(() => {
      throw Error("Unsupported formatToParts");
    });
  try {
    const now = Date.parse("2026-12-08T06:35:12.345Z");
    const zone = "Asia/Kathmandu";
    const field = nextCustomStatusDate(now, zone);
    expect(field).toBe("2026-12-08T12:30");
    const at = Date.parse("2026-12-08T06:45:00Z");
    expect(customStatusExpiry("date_and_time", now, zone, "en", field)).toBe(
      at,
    );
    expect(customStatusDateInput(at, zone)).toBe(field);
    expect(customStatusExpiry("today", now, zone, "en", "")).toBe(
      Date.parse("2026-12-08T18:15:00Z"),
    );
  } finally {
    parts.mockRestore();
    guard.mockRestore();
  }
});
