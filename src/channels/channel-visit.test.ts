import { expect, test, vi } from "vitest";
import { channelVisitQueue } from "./channel-visit.ts";

test("orders receipt, departure and the next channel when the first server response is late", async () => {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const recordChannelVisit = vi.fn(
    async (_team: string, channel: string | null) => {
      if (channel === "A") await hold;
      return null;
    },
  );
  const a = vi.fn(),
    b = vi.fn();
  const queue = channelVisitQueue({ recordChannelVisit });
  queue.select("team", "A", true, a);
  await vi.waitFor(() =>
    expect(recordChannelVisit).toHaveBeenCalledWith("team", "A"),
  );
  queue.select("team", null, true, a);
  queue.select("team", "B", true, b);
  expect(recordChannelVisit.mock.calls).toEqual([["team", "A"]]);
  release();
  await vi.waitFor(() => expect(b).toHaveBeenCalledTimes(1));
  expect(a).not.toHaveBeenCalled();
  expect(recordChannelVisit.mock.calls).toEqual([
    ["team", "A"],
    ["team", "B"],
  ]);
  queue.select("team", "B", true, b);
  queue.select("team", null, true, a);
  await vi.waitFor(() =>
    expect(recordChannelVisit.mock.calls).toEqual([
      ["team", "A"],
      ["team", "B"],
      ["team", null],
    ]),
  );
});

test("clears the previous active channel on reconnect if the user left it offline", async () => {
  const recordChannelVisit = vi.fn().mockResolvedValue(null);
  const receipt = vi.fn();
  const queue = channelVisitQueue({ recordChannelVisit });
  queue.select("team", "A", true, receipt);
  await vi.waitFor(() => expect(receipt).toHaveBeenCalledTimes(1));
  queue.select("team", "B", false, receipt);
  queue.select("team", null, false, receipt);
  expect(recordChannelVisit.mock.calls).toEqual([["team", "A"]]);
  queue.select("team", null, true, receipt);
  await vi.waitFor(() =>
    expect(recordChannelVisit.mock.calls).toEqual([
      ["team", "A"],
      ["team", null],
    ]),
  );
});
