import { expect, test, vi } from "vitest";
import { createReadingHistory } from "./reading-history.ts";

const caller = () => new AbortController().signal;

test("each visit keeps its own reading place and a new choice after Back branches there", () => {
  const history = createReadingHistory<{ channel: string; top: number }>();
  const first = { channel: "releases", top: 50 };
  const second = { channel: "releases", top: 300 };
  history.capture(first).shown();
  history.capture({ channel: "town", top: 0 }).shown();
  history.capture(second).shown();
  expect(history.getSnapshot()).toBe(second);
  expect(history.beginReturn(caller())?.commit()).toBe(true);
  expect(history.getSnapshot()?.channel).toBe("town");
  const branch = { channel: "dm", top: 11 };
  history.capture(branch).shown();
  expect(history.beginReturn(caller())?.origin).toBe(branch);
  history.beginReturn(caller())?.commit();
  history.beginReturn(caller())?.commit();
  expect(history.getSnapshot()).toBe(first);
});

test("only the latest 40 confirmed visits can be returned to", () => {
  const history = createReadingHistory<number>();
  for (let i = 0; i < 55; i++) history.capture(i).shown();
  for (let i = 54; i >= 15; i--) {
    expect(history.getSnapshot()).toBe(i);
    expect(history.beginReturn(caller())?.commit()).toBe(true);
  }
  expect(history.hasPrevious()).toBe(false);
  expect(history.beginReturn(caller())).toBeUndefined();
});

test("a stale presentation cannot create a step or notify the window", () => {
  const history = createReadingHistory<string>();
  const changed = vi.fn();
  const unsubscribe = history.subscribe(changed);
  const old = history.capture("old");
  const next = history.capture("new");
  expect(history.hasPrevious()).toBe(false);
  next.shown();
  next.shown();
  old.shown();
  expect(changed).toHaveBeenCalledTimes(1);
  expect(history.getSnapshot()).toBe("new");
  unsubscribe();
  history.clear();
  expect(changed).toHaveBeenCalledTimes(1);
});

test("a return that missed a round trip cannot consume the same place", () => {
  const history = createReadingHistory<string>();
  history.capture("same").shown();
  const stale = history.beginReturn(caller());
  history.capture("same").shown();
  expect(stale?.signal.aborted).toBe(true);
  history.beginReturn(caller())?.commit();
  expect(stale?.commit()).toBe(false);
  const retry = history.beginReturn(caller());
  expect(retry?.commit()).toBe(true);
  expect(retry?.commit()).toBe(false);
});

test("cancellation preserves the step, closing the window retires it", () => {
  const history = createReadingHistory<string>();
  history.capture("source").shown();
  const controller = new AbortController();
  const pending = history.beginReturn(controller.signal);
  controller.abort();
  expect(pending?.commit()).toBe(false);
  const attempt = history.beginReturn(caller());
  const leaving = history.capture("late");
  history.interrupt();
  expect(attempt?.signal.aborted).toBe(true);
  leaving.shown();
  expect(history.getSnapshot()).toBe("source");
  const last = history.capture("last");
  history.close();
  last.shown();
  history.clear();
  history.capture("closed").shown();
  expect(history.hasPrevious()).toBe(false);
});

test("the empty snapshot cannot be recorded as a visit", () => {
  // @ts-expect-error Undefined denotes the absence of an entry.
  const history = createReadingHistory<string | undefined>();
  expect(history.getSnapshot()).toBeUndefined();
});

test("closing a thread drops only its own links and preserves earlier visits", () => {
  const history = createReadingHistory<string>();
  for (const step of ["inbox", "room", "inbox", "inbox"])
    history.capture(step).shown();
  const stale = history.beginReturn(caller());
  history.discardWhile((place) => place === "inbox");
  expect(stale?.commit()).toBe(false);
  expect(history.getSnapshot()).toBe("room");
  history.beginReturn(caller())?.commit();
  expect(history.getSnapshot()).toBe("inbox");
});

test("dismissing an opener cannot revive a replacement superseded by navigation", () => {
  const history = createReadingHistory<string>();
  const saved = (place: string) => place === "Saved";
  history.capture("Saved").shown();
  const write = history.capture("Design", saved);
  history.discardWhile(saved);
  history.capture("Other").shown();
  write.shown();
  expect(history.getSnapshot()).toBe("Other");

  history.capture("Saved").shown();
  const beforeBack = history.capture("Design", saved);
  history.beginReturn(caller())?.commit();
  beforeBack.shown();
  expect(history.getSnapshot()).toBe("Other");
});
