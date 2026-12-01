import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Group } from "../../vendor/mattermost/index.js";
import {
  type PublishedGroupScope,
  usePublishedMentionGroups,
} from "./use-published-mention-groups.ts";

afterEach(cleanup);

function scope(channel: string): PublishedGroupScope {
  return {
    channel: { id: channel.repeat(26), groupConstrained: false },
    team: null,
    policy: { canMentionGroups: true, ldapGroups: false, customGroups: true },
  };
}

function group(id: string): Group {
  return {
    id: id.repeat(26),
    name: "ops",
    source: "custom",
    allowReference: true,
    deleteAt: 0,
    remoteId: null,
  };
}

test.each(["another channel", "no confirmed names"])(
  "returning from %s waits for the current group result",
  async (leave) => {
    const a = scope("a");
    const b = scope("b");
    let publish!: (rows: Group[]) => void;
    const pending = new Promise<Group[]>((done) => {
      publish = done;
    });
    const account = {
      lifetime: new AbortController().signal,
      searchMentionGroups: vi
        .fn<(name: string, signal?: AbortSignal) => Promise<Group[]>>()
        .mockResolvedValueOnce([group("c")])
        .mockReturnValue(pending),
      readAssociatedMentionGroups: vi.fn(),
      readMentionGroupCounts: vi.fn(),
    };
    const props = { room: a, handles: ["ops"] };
    const { result, rerender } = renderHook(
      ({ room, handles }) => usePublishedMentionGroups(account, room, handles),
      { initialProps: props },
    );
    await waitFor(() =>
      expect(result.current.get("ops")?.id).toBe("c".repeat(26)),
    );
    if (leave === "another channel") {
      rerender({ room: b, handles: ["ops"] });
      await waitFor(() =>
        expect(account.searchMentionGroups).toHaveBeenCalledTimes(2),
      );
    } else {
      rerender({ room: a, handles: [] });
    }
    expect(result.current.size).toBe(0);
    rerender(props);
    expect(result.current.size).toBe(0);
    if (leave === "another channel")
      expect(account.searchMentionGroups.mock.calls[1][1]?.aborted).toBe(true);
    await waitFor(() =>
      expect(account.searchMentionGroups).toHaveBeenCalledTimes(
        leave === "another channel" ? 3 : 2,
      ),
    );
    await act(async () => publish([group("d")]));
    await waitFor(() =>
      expect(result.current.get("ops")?.id).toBe("d".repeat(26)),
    );
  },
);

test("a page of distinct unknown handles shares a single scoped directory", async () => {
  const account = {
    lifetime: new AbortController().signal,
    searchMentionGroups: vi.fn().mockResolvedValue([group("c")]),
    readAssociatedMentionGroups: vi.fn(),
    readMentionGroupCounts: vi.fn(),
  };
  const page = scope("a");
  const { result } = renderHook(() =>
    usePublishedMentionGroups(account, page, ["one", "ops", "three", "ops"]),
  );
  await waitFor(() => expect([...result.current.keys()]).toEqual(["ops"]));
  expect(account.searchMentionGroups.mock.calls).toEqual([
    ["", expect.any(AbortSignal)],
  ]);
});
