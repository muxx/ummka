import { expect, test } from "vitest";
import { threadOpeningPosition } from "./thread-opening-position.ts";

const opening = { placeOpeningAtEnd: true, newOpeningUnread: false };
const pending = {
  active: true,
  arrival: false,
  retained: false,
  placedUnread: false,
};
const confirmed = { ...opening, firstUnread: "answer" };
test("a manual move retires preview and unread placement until a new link", () => {
  const moved = { ...pending, active: false };
  for (const target of [
    opening,
    { ...opening, openingPreview: {} },
    confirmed,
  ]) {
    expect(threadOpeningPosition(target, moved)).toBe("restore");
    const linked = { ...target, focusedId: "target" };
    expect(threadOpeningPosition(linked, moved)).toBe("restore");
    expect(threadOpeningPosition(linked, { ...moved, arrival: true })).toBe(
      "link",
    );
  }
});
test("confirming a preview uses the same line or places one marker, never the end first", () => {
  const preview = { ...opening, openingPreview: { postId: "answer" } };
  expect(threadOpeningPosition(opening, pending)).toBe("end");
  expect(threadOpeningPosition(preview, pending)).toBe("preview");
  expect(threadOpeningPosition({ ...preview, ...confirmed }, pending)).toBe(
    "unread",
  );
  expect(
    threadOpeningPosition(confirmed, { ...pending, keptId: "answer" }),
  ).toBe("keepUnread");
  expect(
    threadOpeningPosition(confirmed, { ...pending, placedUnread: true }),
  ).toBe("restore");
});
test("only newly arrived unread replies may replace a retained position", () => {
  const retained = { ...pending, retained: true };
  expect(threadOpeningPosition(confirmed, retained)).toBe("restore");
  expect(
    threadOpeningPosition({ ...confirmed, newOpeningUnread: true }, retained),
  ).toBe("unread");
  expect(
    threadOpeningPosition(
      { ...confirmed, newOpeningUnread: true, focusedId: "target" },
      retained,
    ),
  ).toBe("restore");
});
test("an earlier placement cannot suppress a pending preview when membership is rechecked", () => {
  const preview = { ...opening, openingPreview: { postId: "answer" } };
  expect(
    threadOpeningPosition(preview, { ...pending, placedUnread: true }),
  ).toBe("preview");
});
