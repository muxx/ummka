import { expect, test, vi } from "vitest";
import { composerTyping } from "./composer-typing.ts";

const channelId = "a".repeat(26);
const second = "b".repeat(26);
const rootId = "r".repeat(26);
const teamId = "t".repeat(26);

test("channel and thread share a strict interval, including policy disable/re-enable", async () => {
  const send = vi.fn(async (_channel: string, _root?: string) => true);
  let time = 5,
    enabled = false;
  const currentPolicy = () => ({
    enabled,
    intervalMs: "3000",
    maxMembers: "3",
  });
  const signal = composerTyping(currentPolicy, send, () => time);
  await signal({ channelId }, 2);
  enabled = true;
  await signal({ channelId }, undefined);
  await signal({ channelId }, 3);
  expect(send).not.toHaveBeenCalled();
  await signal({ channelId }, 2);
  time += 2999;
  await signal({ channelId: second, rootId }, 2);
  time++;
  await signal({ channelId: second, rootId }, 2);
  enabled = false;
  time++;
  await signal({ channelId: second, rootId }, 2);
  expect(send.mock.calls).toEqual([[channelId, undefined, undefined]]);
  enabled = true;
  await signal({ channelId: second, rootId }, 2, teamId);
  expect(send.mock.calls).toEqual([
    [channelId, undefined, undefined],
    [second, rootId, teamId],
  ]);
  await composerTyping(currentPolicy, send, () => time)({ channelId }, 2);
  expect(send).toHaveBeenCalledTimes(3);
});

test("a busy or disconnected writer drops the input and the next fresh edit can send", async () => {
  const send = vi.fn<(channel: string, root?: string) => Promise<boolean>>();
  let reject!: (error: unknown) => void;
  send.mockImplementationOnce(
    () =>
      new Promise((_resolve, refuse) => {
        reject = refuse;
      }),
  );
  send.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const signal = composerTyping(
    () => ({ enabled: true, intervalMs: "3000", maxMembers: "3" }),
    send,
    () => 4,
  );
  const pending = signal({ channelId }, 2);
  await signal({ channelId: second, rootId }, 2);
  expect(send).toHaveBeenCalledTimes(1);
  reject(new Error("socket ended"));
  await pending;
  expect(send).toHaveBeenCalledTimes(1);
  await signal({ channelId: second, rootId }, 2);
  await signal({ channelId: second, rootId }, 2);
  expect(send.mock.calls).toEqual([
    [channelId, undefined, undefined],
    [second, rootId, undefined],
    [second, rootId, undefined],
  ]);
});
