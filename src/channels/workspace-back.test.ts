import { expect, test } from "vitest";
import { workspaceBack } from "./workspace-back.ts";

const thread = () => {};
const reading = () => {};
const search = () => {};
const pins = () => {};
const draft = () => {};
const drawer = () => {};
const edit = () => {};
const files = { label: "Channel files", run: () => {} };
const pending = { label: "Cancel step", run: () => {} };
const results = { label: "Results", run: () => {} };
const saved = { label: "Saved", run: () => {} };
const collection = { label: "Pinned posts", run: () => {} };

test.each([
  [
    "visible search above a thread",
    { search: { back: search }, thread },
    search,
  ],
  ["drawer above an edit", { drawer, edit, reading }, drawer],
  ["inline edit above reading history", { edit, reading }, edit],
  ["pins opened from details", { pinsFromInfo: pins, reading }, pins],
  ["draft opened in a thread", { draft, thread, results }, draft],
  [
    "manually opened thread over results",
    { manualThread: true, thread, results },
    thread,
  ],
  [
    "search dialog above reading history",
    { search: { back: search }, reading },
    search,
  ],
  [
    "inactive search still covers its thread",
    { search: { back: null }, thread },
    null,
  ],
] as const)("%s", (_, view, action) => {
  expect(workspaceBack(view)).toEqual({
    escape: action,
    global: action,
    button: undefined,
  });
});

test.each([
  ["files before reading history", { files, reading }, files],
  ["a pending step before a draft", { pending, draft, results }, pending],
  [
    "a saved post before result traversal",
    { saved, results, collection },
    saved,
  ],
  ["an addressed reply from search", { results, thread }, results],
  [
    "a post in pins opened from details",
    { collection, pinsFromInfo: pins },
    collection,
  ],
] as const)(
  "%s shares the button with Escape and global Back",
  (_, view, button) => {
    expect(workspaceBack(view)).toEqual({
      escape: button.run,
      global: button.run,
      button,
    });
  },
);

test.each([
  ["reading over a thread", { reading, thread, results }, thread, reading],
  ["reading without a thread", { reading, results }, null, reading],
  [
    "results list over reading history",
    { search: { back: search }, reading },
    search,
    search,
  ],
  ["ordinary visit", { visit: reading }, null, reading],
  [
    "manual thread over a link",
    { manualThread: true, thread, reading },
    thread,
    thread,
  ],
  [
    "search over a visit",
    { search: { back: null }, visit: reading },
    null,
    null,
  ],
  ["plain workspace", {}, null, null],
] as const)(
  "%s distinguishes Escape and global Back",
  (_, view, onEscape, globalBack) => {
    expect(workspaceBack(view)).toEqual({
      escape: onEscape,
      global: globalBack,
      button: undefined,
    });
  },
);
