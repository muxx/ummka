import { afterEach, expect, test, vi } from "vitest";
import {
  FetchError,
  type Reaction,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import type { RecentEmoji } from "../mattermost/account-recent-emoji.ts";
import { composerEmojiHistory } from "./composer-emoji-history.ts";
import { submitSelectedPostReaction } from "./submit-selected-post-reaction.ts";

const channelId = "c".repeat(26);
const userId = "u".repeat(26);
const peerId = "p".repeat(26);
const customId = "e".repeat(26);
const root = { id: "r".repeat(26), channelId, rootId: null, type: "" };
const reply = { id: "t".repeat(26), channelId, rootId: root.id, type: "" };

type Account = Parameters<typeof submitSelectedPostReaction>[0]["account"];
type Selection = Parameters<typeof submitSelectedPostReaction>[1];
const access: Selection["access"] = {
  online: true,
  archived: false,
  add: "allowed",
  remove: "allowed",
  uniqueLimit: 4,
};
const tone = { kind: "standard", name: "+1_light_skin_tone" } as const;
const custom = { kind: "custom", id: customId, name: "fixture_party" } as const;
function confirmed(
  postId: string,
  emojiName: string,
  author = userId,
): Reaction {
  return {
    postId,
    emojiName,
    userId: author,
    channelId,
    createAt: 100,
    updateAt: 100,
    deleteAt: 0,
    remoteId: "",
  };
}
function fixture(id = userId) {
  let entries: RecentEmoji[] = [];
  const readPostReactions = vi
    .fn<Account["readPostReactions"]>()
    .mockResolvedValue([]);
  const account = {
    readPostReactions,
    addOwnReaction: vi
      .fn<Account["addOwnReaction"]>()
      .mockImplementation(async (postId, name) => confirmed(postId, name, id)),
    removeOwnReaction: vi
      .fn<Account["removeOwnReaction"]>()
      .mockResolvedValue(),
    refreshAcknowledgedPostReactions:
      vi.fn<Account["refreshAcknowledgedPostReactions"]>(),
    verifySelectedPostReactions: vi
      .fn<Account["verifySelectedPostReactions"]>()
      .mockImplementation(({ postId }, signal) =>
        readPostReactions(postId, signal),
      ),
    readCustomEmoji: vi.fn<Account["readCustomEmoji"]>().mockResolvedValue({
      kind: "found",
      emoji: {
        id: customId,
        name: custom.name,
        creatorId: id,
        createAt: 100,
        updateAt: 100,
        deleteAt: 0,
      },
    }),
    readRecentEmoji: vi
      .fn<Account["readRecentEmoji"]>()
      .mockImplementation(async () => [...entries]),
    rememberRecentEmoji: vi
      .fn<Account["rememberRecentEmoji"]>()
      .mockImplementation(async (choice) => {
        entries = [
          choice,
          ...entries.filter(({ name }) => name !== choice.name),
        ];
      }),
  };
  return {
    account,
    history: composerEmojiHistory(account),
    context: { account, channelId, userId: id },
  };
}
function request(
  post: Selection["post"],
  emoji: Selection["emoji"],
  action: Selection["action"] = "add",
): Selection {
  return { post, emoji, action, access };
}
afterEach(() => vi.restoreAllMocks());

test("a delayed receipt stays on the captured post and a second action on the same post sends nothing", async () => {
  const { account, context, history } = fixture();
  let confirm!: (value: Reaction) => void;
  const sent = new Promise<Reaction>((resolve) => {
    confirm = resolve;
  });
  account.addOwnReaction.mockReturnValueOnce(sent);
  const choice = request(reply, tone);
  const pending = submitSelectedPostReaction(context, choice);
  await vi.waitFor(() =>
    expect(account.addOwnReaction).toHaveBeenCalledExactlyOnceWith(
      reply.id,
      tone.name,
      undefined,
    ),
  );
  expect(
    await submitSelectedPostReaction(context, request(reply, custom)),
  ).toEqual({
    kind: "busy",
    target: { id: reply.id, channelId, rootId: root.id },
  });
  expect(account.readPostReactions).toHaveBeenCalledTimes(1);
  choice.post = root;
  expect(
    await submitSelectedPostReaction(context, request(root, custom)),
  ).toMatchObject({
    kind: "applied",
    action: "add",
    target: { id: root.id, rootId: null },
  });
  expect(account.readCustomEmoji).toHaveBeenCalledExactlyOnceWith(
    custom.name,
    undefined,
  );
  confirm(confirmed(reply.id, tone.name));
  expect(await pending).toMatchObject({
    kind: "applied",
    action: "add",
    target: { id: reply.id, channelId, rootId: root.id },
    reaction: confirmed(reply.id, tone.name),
  });
  await history.refresh();
  expect(history.getSnapshot()).toEqual([tone, custom]);
  expect(account.rememberRecentEmoji.mock.calls).toEqual([[custom], [tone]]);
  expect(account.refreshAcknowledgedPostReactions.mock.calls).toEqual([
    [{ channelId, postId: root.id }],
    [{ channelId, postId: reply.id }],
  ]);
});

test("palette aliases use an existing exact server name, while a badge keeps its own spelling", async () => {
  const { account, context, history } = fixture();
  const alias = "thumbsup_light_skin_tone";
  account.readPostReactions.mockResolvedValueOnce([
    confirmed(root.id, alias, peerId),
  ]);
  expect(
    await submitSelectedPostReaction(context, {
      ...request(root, tone),
      access: { ...access, uniqueLimit: 1 },
    }),
  ).toMatchObject({ kind: "applied", reaction: { emojiName: alias } });
  expect(account.addOwnReaction).toHaveBeenCalledExactlyOnceWith(
    root.id,
    alias,
    undefined,
  );
  await history.refresh();
  expect(history.getSnapshot()).toEqual([tone]);

  const own = confirmed(root.id, alias);
  account.readPostReactions.mockResolvedValue([own]);
  expect(
    await submitSelectedPostReaction(context, request(root, tone)),
  ).toMatchObject({
    kind: "alreadyAdded",
    emojiName: alias,
  });
  expect(
    await submitSelectedPostReaction(context, request(root, alias, "toggle")),
  ).toMatchObject({
    kind: "applied",
    action: "remove",
    emojiName: alias,
  });
  expect(account.removeOwnReaction).toHaveBeenCalledExactlyOnceWith(
    root.id,
    alias,
    undefined,
  );
  expect(account.rememberRecentEmoji).toHaveBeenCalledExactlyOnceWith(tone);
});

test.each([
  ["offline", { ...access, online: false }],
  ["archived", { ...access, archived: true }],
  ["permissionDenied", { ...access, add: "denied" as const }],
  ["permissionUnknown", { ...access, add: "unknown" as const }],
  ["limitUnknown", { ...access, uniqueLimit: undefined }],
  ["limitReached", { ...access, uniqueLimit: 0 }],
] as const)(
  "uses the existing policy for %s without writing a reaction or recents",
  async (kind, current) => {
    const { account, context } = fixture();
    await expect(
      submitSelectedPostReaction(context, {
        ...request(root, tone),
        access: current,
      }),
    ).resolves.toMatchObject({ kind });
    expect(account.addOwnReaction).not.toHaveBeenCalled();
    expect(account.removeOwnReaction).not.toHaveBeenCalled();
    expect(account.rememberRecentEmoji).not.toHaveBeenCalled();
  },
);

test("a custom name whose current signed identity changed cannot enter recents or react", async () => {
  const { account, context } = fixture();
  await expect(
    submitSelectedPostReaction(
      context,
      request(root, { ...custom, id: peerId }),
    ),
  ).resolves.toMatchObject({ kind: "emojiUnavailable" });
  expect(account.addOwnReaction).not.toHaveBeenCalled();
  expect(account.rememberRecentEmoji).not.toHaveBeenCalled();
});

test("only a signed Mattermost refusal is final; a lost acknowledgement offers a single scoped read", async () => {
  const { account, context, history } = fixture();
  const refused = new ResponseError(
    Response.json(
      {
        status_code: 403,
        id: "api.reaction.save.permission",
        message: "Forbidden",
      },
      { status: 403 },
    ),
  );
  account.addOwnReaction.mockRejectedValueOnce(refused);
  await expect(
    submitSelectedPostReaction(context, request(root, tone)),
  ).resolves.toMatchObject({
    kind: "refused",
    refusal: { status: 403, code: "api.reaction.save.permission" },
  });
  account.addOwnReaction.mockRejectedValueOnce(
    new FetchError(new TypeError("response lost")),
  );
  const selection = request(reply, tone);
  const uncertain = await submitSelectedPostReaction(context, selection);
  expect(uncertain).toMatchObject({
    kind: "unconfirmed",
    action: "add",
    target: { id: reply.id, rootId: root.id },
    emojiName: tone.name,
  });
  if (uncertain.kind !== "unconfirmed")
    throw new Error("Expected an uncertain reaction");
  selection.post = root;
  const lostRead = new FetchError(new TypeError("read failed"));
  account.readPostReactions.mockRejectedValueOnce(lostRead);
  await expect(uncertain.check()).rejects.toBe(lostRead);
  expect(account.readPostReactions).toHaveBeenCalledTimes(3);

  // The GET confirms an own row but cannot distinguish our write from a second client's.
  const existingReaction = confirmed(reply.id, tone.name);
  account.readPostReactions.mockResolvedValueOnce([existingReaction]);
  await expect(uncertain.check()).resolves.toEqual({
    own: true,
    reactions: [existingReaction],
  });
  expect(account.refreshAcknowledgedPostReactions).not.toHaveBeenCalled();
  expect(account.verifySelectedPostReactions.mock.calls).toEqual([
    [{ channelId, postId: reply.id }, undefined],
    [{ channelId, postId: reply.id }, undefined],
  ]);
  expect(account.readPostReactions.mock.calls.map(([id]) => id)).toEqual([
    root.id,
    reply.id,
    reply.id,
    reply.id,
  ]);
  expect(account.addOwnReaction).toHaveBeenCalledTimes(2);
  expect(account.removeOwnReaction).not.toHaveBeenCalled();
  await history.refresh();
  expect(history.getSnapshot()).toEqual([]);
  expect(account.rememberRecentEmoji).not.toHaveBeenCalled();
});

test("a lost removal can only reread its original post and current own reaction", async () => {
  const { account, context } = fixture();
  account.readPostReactions.mockResolvedValueOnce([
    confirmed(reply.id, tone.name),
  ]);
  account.removeOwnReaction.mockRejectedValueOnce(
    new FetchError(new TypeError("response lost")),
  );
  const result = await submitSelectedPostReaction(
    context,
    request(reply, tone, "toggle"),
  );
  expect(result).toMatchObject({
    kind: "unconfirmed",
    action: "remove",
    emojiName: tone.name,
  });
  if (result.kind !== "unconfirmed")
    throw new Error("Expected an uncertain reaction");
  const peerReaction = confirmed(reply.id, tone.name, peerId);
  account.readPostReactions.mockResolvedValueOnce([peerReaction]);
  await expect(result.check()).resolves.toEqual({
    own: false,
    reactions: [peerReaction],
  });
  expect(account.readPostReactions).toHaveBeenCalledTimes(2);
  expect(account.removeOwnReaction).toHaveBeenCalledExactlyOnceWith(
    reply.id,
    tone.name,
    undefined,
  );
  expect(account.addOwnReaction).not.toHaveBeenCalled();
  expect(account.rememberRecentEmoji).not.toHaveBeenCalled();
});

test("unreadable mutation replies and receipts from another channel or user cannot confirm the selected reaction", async () => {
  const { account, context } = fixture();
  account.addOwnReaction
    .mockResolvedValueOnce({
      ...confirmed(root.id, tone.name),
      channelId: peerId,
    })
    .mockResolvedValueOnce(confirmed(root.id, tone.name, peerId))
    .mockRejectedValueOnce(
      new ResponseError(new Response("proxy", { status: 403 })),
    );
  for (let attempt = 0; attempt < 3; attempt++) {
    await expect(
      submitSelectedPostReaction(context, request(root, tone)),
    ).resolves.toMatchObject({ kind: "unconfirmed" });
  }
  expect(account.rememberRecentEmoji).not.toHaveBeenCalled();
});

test("failed admission stays a read error and closing the account suppresses a late receipt", async () => {
  const { account, context } = fixture();
  const inaccessible = new FetchError(new TypeError("channel unavailable"));
  account.readPostReactions.mockRejectedValueOnce(inaccessible);
  await expect(
    submitSelectedPostReaction(context, request(root, tone)),
  ).rejects.toBe(inaccessible);
  expect(account.addOwnReaction).not.toHaveBeenCalled();
  const controller = new AbortController();
  const closed = Error("account closed");
  account.addOwnReaction.mockImplementationOnce(async () => {
    controller.abort(closed);
    return confirmed(reply.id, tone.name);
  });
  await expect(
    submitSelectedPostReaction(
      context,
      request(reply, tone),
      controller.signal,
    ),
  ).rejects.toBe(closed);
  expect(account.rememberRecentEmoji).not.toHaveBeenCalled();
});

test("a failed write to recents preserves the server receipt and cannot alter a peer history", async () => {
  const { account, context, history } = fixture();
  const peer = fixture(peerId);
  account.rememberRecentEmoji.mockRejectedValueOnce(
    Error("SQLite unavailable"),
  );
  expect(
    await submitSelectedPostReaction(context, request(root, tone)),
  ).toMatchObject({ kind: "applied", action: "add" });
  expect(
    await submitSelectedPostReaction(peer.context, request(root, custom)),
  ).toMatchObject({ kind: "applied", action: "add" });
  await Promise.all([history.refresh(), peer.history.refresh()]);
  expect(history.getSnapshot()).toEqual([]);
  expect(peer.history.getSnapshot()).toEqual([custom]);
});
