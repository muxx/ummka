import type { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;

export const reminderHistory = {
  channelId: "reminderhistory".padEnd(26, "c"),
  ids: "abcdefgh".split("").map((part) => `reminder${part}`.padEnd(26, part)),
  targets: "mnopqr".split("").map((part) => part.repeat(26)),
  text: "Saved delivered reminder",
  username: "original.author",
};

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}

export async function checkStoredPostReminders(
  account: Account,
  other: Account,
  reopen: () => Promise<Account>,
  report: () => Promise<void>,
) {
  const { channelId, ids, targets, text, username } = reminderHistory;
  const query = { kind: "latest", channelId, collapsedThreads: false } as const;
  await account.refreshChannelHistory(query);
  const latest = await account.readChannelWindow({ ...query, limit: 20 });
  for (const [index, postId] of targets.entries()) {
    const row = latest?.posts.find((post) => post.id === ids[index]);
    const target = row?.reminderTarget;
    check(
      row?.message === text &&
        target?.kind === "target" &&
        target.postId === postId &&
        target.teamName === (index < 2 ? "winter" : "") &&
        target.username === username,
      "The signed channel lost a delivered reminder target",
    );
  }
  const invalid = await account.readSavedPost(channelId, ids[6]);
  check(
    invalid?.message === text && invalid.reminderTarget?.kind === "unavailable",
    "The invalid reminder target removed or reclassified the original text",
  );
  const plain = await account.readSavedPost(channelId, ids[7]);
  check(
    plain?.type === "" && plain.reminderTarget === undefined,
    "An ordinary message acquired a reminder target",
  );
  check(
    !(await other.readSavedPost(channelId, ids[0])),
    "A different installation read the saved reminder",
  );

  const signal = new AbortController().signal;
  const updated = await account.applyChannelPostEvents(
    channelId,
    [
      { kind: "edited", channelId, postId: ids[0], rootId: null },
      { kind: "edited", channelId, postId: ids[1], rootId: null },
      { kind: "deleted", channelId, postId: ids[2], rootId: null },
    ],
    signal,
  );
  check(
    updated.changes.some(
      (row) =>
        row.kind === "save" &&
        row.id === ids[0] &&
        row.reminderTarget?.kind === "unavailable",
    ) &&
      updated.refused?.length === 1 &&
      updated.refused[0] === ids[1],
    "The post event did not verify its signed result",
  );
  const reloaded = await reopen();
  try {
    const saved = await reloaded.readChannelWindow({ ...query, limit: 20 });
    const savedTarget = (id: string) =>
      saved?.posts.find((row) => row.id === id)?.reminderTarget;
    const teamReply = savedTarget(ids[1]);
    const groupReply = savedTarget(ids[5]);
    check(
      savedTarget(ids[0])?.kind === "unavailable" &&
        teamReply?.kind === "target" &&
        teamReply.postId === targets[1] &&
        groupReply?.kind === "target" &&
        groupReply.postId === targets[5] &&
        !(await reloaded.readSavedPost(channelId, ids[2])),
      "A reopened signed connection lost the reminder update or deletion",
    );
  } finally {
    await reloaded.close();
  }
  await report();
}
