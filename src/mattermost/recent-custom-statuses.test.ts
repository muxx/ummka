import { expect, test } from "vitest";
import { recentCustomStatuses } from "./recent-custom-statuses.ts";

test("reads only the native recent-status preference and preserves server order and long built-ins", () => {
  const emoji =
    "people_holding_hands_medium_light_skin_tone_medium_light_skin_tone";
  const items = Array.from({ length: 6 }, (_, i) => ({
    emoji,
    text: `Status ${i}`,
    duration: "one_hour",
    expires_at: "2020-12-01T10:00:00Z",
  }));
  const rows = recentCustomStatuses([
    { category: "other", name: "recent_custom_statuses", value: "invalid" },
    {
      category: "custom_status",
      name: "recent_custom_statuses",
      value: JSON.stringify(items),
    },
  ]);
  expect(rows).toEqual(
    items
      .slice(0, 5)
      .map(({ emoji, text, duration }) => ({ emoji, text, duration })),
  );
  expect(recentCustomStatuses([])).toEqual([]);
});

test("keeps a text-only recent status alongside a status with an emoji", () => {
  const values = [
    { text: "Review", emoji: "" },
    { text: "Meeting", emoji: "calendar", duration: "one_hour" },
  ];
  expect(
    recentCustomStatuses([
      {
        category: "custom_status",
        name: "recent_custom_statuses",
        value: JSON.stringify([{ emoji: "", text: " " }, ...values]),
      },
    ]),
  ).toEqual([
    { text: "Review", emoji: "speech_balloon", duration: "" },
    values[1],
  ]);
});
