import type { PostAcknowledgements } from "../../src/mattermost/channel-post-records.ts";
import type { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

export const acknowledgedHistory = {
  channelId: "ackhistory".padEnd(26, "c"),
  rootId: "ackroot".padEnd(26, "r"),
  replyId: "ackreply".padEnd(26, "p"),
  peer: "b".repeat(26),
  time: 1730000000000,
};

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}

function count(state: PostAcknowledgements | undefined) {
  return state?.kind === "requested" ? state.participants.length : undefined;
}

export async function checkStoredPostAcknowledgements(
  account: Awaited<ReturnType<typeof openAccountRestConnection>>,
  reopen: () => ReturnType<typeof openAccountRestConnection>,
  observe: (step: string, detail: string) => Promise<void>,
) {
  const { channelId, rootId, replyId, peer, time } = acknowledgedHistory;
  const query = { kind: "latest", channelId, collapsedThreads: false } as const;
  const saved = () => account.readSavedPost(channelId, rootId);
  const latest = () => account.readChannelWindow({ ...query, limit: 20 });
  await account.refreshChannelHistory(query);
  const initial = (await latest())?.posts.find((post) => post.id === rootId);
  check(
    initial?.acknowledgements?.kind === "requested" &&
      initial.acknowledgements.participants.length === 2 &&
      initial.acknowledgements.participants[1].userId === peer &&
      initial.acknowledgements.participants[1].acknowledgedAt === time + 1,
    "The signed channel lost confirmed acknowledgement participants",
  );

  await account.refreshChannelHistory(query);
  check(
    count((await saved())?.acknowledgements) === 2,
    "An unordered partial root erased the confirmed participants",
  );
  const reply = await account.readSavedPost(channelId, replyId);
  check(
    reply?.acknowledgements?.kind === "notRequested",
    "A complete reply without a request must be known",
  );

  const delayed = account.refreshChannelHistory(query);
  // Register the rejection immediately. An unexpected HTTP response still fails
  // the scenario once the held request is released.
  void delayed.catch(() => {});
  await observe("acknowledgement-history-held", "");
  const thread = await account.readThreadPage({
    channelId,
    rootId,
    collapsedThreads: false,
    direction: "down",
  });
  check(
    thread.kind === "page" && count(thread.root.acknowledgements) === 0,
    "The complete thread did not clear its last participants",
  );
  await observe("acknowledgement-history-release", "");
  await delayed;
  check(
    count((await saved())?.acknowledgements) === 0,
    "An older channel response restored an acknowledgement that was removed",
  );

  const anchor = await account.readPostAnchor(rootId);
  check(
    anchor.post?.acknowledgements?.kind === "notRequested",
    "The exact signed post did not publish its disabled request",
  );
  const reopened = await reopen();
  try {
    const savedPage = await reopened.readChannelWindow({ ...query, limit: 20 });
    const restored = savedPage?.posts.find((post) => post.id === rootId);
    check(
      restored?.acknowledgements?.kind === "notRequested",
      "The ordinary reopened SQLite page lost the latest acknowledgement state",
    );
  } finally {
    await reopened.close();
  }
  await observe("acknowledgement-history-complete", "");
}
