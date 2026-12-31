import { expect, test } from "vitest";
import {
  ThreadOpening,
  threadOpeningPosition,
} from "./thread-opening-position.ts";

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

const feed = { ...opening, waitingForMark: false, openingAtUnread: false };
const retainedPlace = { top: 60, atEnd: false };

test("only a provisional end waits for unread confirmation", () => {
  const settled = new ThreadOpening();
  expect(settled.next(feed, true)).toBe("end");
  expect(settled.active).toBe(false);
  expect(settled.userNavigated).toBe(false);
  expect(settled.next({ ...feed, ...confirmed }, false)).toBe("restore");

  for (const waiting of [{ waitingForMark: true }, { openingAtUnread: true }]) {
    const visit = new ThreadOpening();
    const props = { ...feed, ...waiting };
    expect(visit.next(props, true)).toBe("end");
    expect(visit.pendingUnread(props)).toBe(true);
    const ready = { ...props, ...confirmed };
    expect(visit.next(ready, false)).toBe("unread");
    // The marker was missing on that commit. Keep a matching preview
    // when it is finally mounted instead of centering the same row.
    expect(visit.next(ready, false, "answer")).toBe("keepUnread");
    visit.unreadPlaced();
    expect(visit.pendingUnread(ready)).toBe(false);
    expect(visit.hasUnreadOrManualAnchor).toBe(true);
    expect(visit.next(ready, false)).toBe("restore");
  }
});

test("a parked thread waits for new unread replies only until the reader moves", () => {
  const visit = new ThreadOpening();
  const saved = { ...feed, ...confirmed, retainedPlace, waitingForMark: true };
  expect(visit.pendingUnread(saved)).toBe(false);
  expect(visit.next(saved, true)).toBe("restore");
  const refreshed = { ...saved, newOpeningUnread: true };
  expect(visit.pendingUnread(refreshed)).toBe(true);
  visit.readerMoved();
  expect(visit.pendingUnread(refreshed)).toBe(false);
  expect(visit.next(refreshed, false)).toBe("restore");
});

test("a link is consumed only when mounted and a new request can revisit the same row", () => {
  const visit = new ThreadOpening();
  const request = { id: "answer" };
  const link = { ...feed, focusedId: "answer", arrivalRequest: request };
  expect(visit.next({ ...link, retainedPlace }, true)).toBe("restore");
  visit.readerMoved();
  expect(visit.next(link, false)).toBe("link");
  expect(visit.active).toBe(true);
  expect(visit.userNavigated).toBe(true);
  expect(visit.next(link, false)).toBe("link");
  visit.linkPlaced(request);
  visit.stop();
  expect(visit.next(link, false)).toBe("restore");
  expect(visit.next({ ...link, arrivalRequest: { ...request } }, false)).toBe(
    "link",
  );
  expect(visit.hasUnreadOrManualAnchor).toBe(true);
});

test("numeric requests include zero and are scoped to one mounted feed", () => {
  const visit = new ThreadOpening();
  const link = { ...feed, focusedId: "answer", arrivalRequest: 0 };
  expect(visit.next(link, true)).toBe("link");
  visit.linkPlaced(0);
  expect(visit.next(link, false)).toBe("restore");
  expect(visit.next({ ...link, arrivalRequest: 1 }, false)).toBe("link");
  expect(new ThreadOpening().next(link, false)).toBe("link");
});
