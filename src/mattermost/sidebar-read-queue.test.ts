import { expect, test } from "vitest";
import {
  bindAccountDirectoryReads,
  sidebarReadsFor,
} from "./sidebar-read-queue.ts";

test("the history observer cannot supersede a workspace sidebar read through another account connection", async () => {
  const visible = new AbortController(),
    background = new AbortController(),
    peer = new AbortController();
  const roster = bindAccountDirectoryReads(
    "https://chat.test",
    "reader",
    visible.signal,
  );
  expect(
    bindAccountDirectoryReads("https://chat.test", "reader", background.signal),
  ).toBe(roster);
  expect(
    bindAccountDirectoryReads("https://chat.test", "another", peer.signal),
  ).not.toBe(roster);
  const workspace = sidebarReadsFor(visible.signal, "team");
  const history = sidebarReadsFor(background.signal, "team");
  const calls: string[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const screen = workspace.action(visible.signal, async () => {
    calls.push("workspace begin");
    entered();
    await held;
    calls.push("workspace commit");
  });
  await started;
  const sweep = history.background(background.signal, async () => {
    calls.push("history begin");
  });
  await sidebarReadsFor(peer.signal, "team").passive(peer.signal, async () => {
    calls.push("peer");
  });
  expect(calls).toEqual(["workspace begin", "peer"]);
  release();
  await Promise.all([screen, sweep]);
  expect(calls).toEqual([
    "workspace begin",
    "peer",
    "workspace commit",
    "history begin",
  ]);
  visible.abort();
  expect(sidebarReadsFor(background.signal, "team")).toBe(history);
  background.abort();
  peer.abort();
  const reopen = new AbortController();
  expect(
    bindAccountDirectoryReads("https://chat.test", "reader", reopen.signal),
  ).not.toBe(roster);
  reopen.abort();
});
