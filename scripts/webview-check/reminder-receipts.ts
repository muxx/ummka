import type { ChannelEventNotice } from "../../src/mattermost/account-channel-events.ts";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

export const reminderReceiptScenario = {
  ownerPath: "/reminder-receipt-window",
  peerPath: "/reminder-receipt-peer",
  peer: "b".repeat(26),
  channel: "r".repeat(26),
  root: "p".repeat(26),
  reply: "q".repeat(26),
  first: "m".repeat(26),
  second: "n".repeat(26),
  team: "s".repeat(26),
  retiring: "t".repeat(26),
  cutoff: "u".repeat(26),
  deadline: 1_817_000_123,
};

type Receipt = Extract<ChannelEventNotice, { kind: "ownPostReminderReceipt" }>;
type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;
const fixture = reminderReceiptScenario;
const latest = {
  kind: "latest",
  channelId: fixture.channel,
  collapsedThreads: false,
} as const;

function check(value: unknown, label: string): asserts value {
  if (!value) throw Error(label);
}

function waiting() {
  let reach!: () => void;
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  return { reach, reached };
}

function cancelled(signal: AbortSignal) {
  return new Promise<void>((resolve) =>
    signal.addEventListener("abort", () => resolve(), { once: true }),
  );
}

function compare(
  actual: Receipt | undefined,
  id: string,
  postId: string,
  teamName: string,
  username?: string,
) {
  check(
    actual?.receiptId === id &&
      actual.postId === postId &&
      actual.channelId === fixture.channel &&
      actual.teamName === teamName &&
      actual.username === username &&
      actual.targetTime === fixture.deadline,
    "The signed reminder receipt did not project its actual address and time",
  );
  const keys = [
    "kind",
    "receiptId",
    "channelId",
    "postId",
    "teamName",
    "targetTime",
  ];
  if (username) keys.push("username");
  check(
    Object.keys(actual).sort().join() === keys.sort().join(),
    "The signed reminder leaked unrelated raw post fields",
  );
}

async function checkHistory(owner: Account) {
  const saved = await owner.readChannelWindow({ ...latest, limit: 20 });
  const expected = [fixture.root, fixture.reply].sort().join();
  check(
    saved?.posts
      .map((row) => row.id)
      .sort()
      .join() === expected,
    "The ordinary history changed during personal receipt delivery",
  );
  for (const id of [
    fixture.first,
    fixture.second,
    fixture.team,
    fixture.retiring,
  ])
    check(
      (await owner.readSavedPost(fixture.channel, id)) === null,
      "A personal receipt escaped into signed SQLite history",
    );
}

export async function checkColdReminderReceiptHistory(
  origin: string,
  userId: string,
) {
  const owner = await openAccountRestConnection(
    `${origin}${fixture.ownerPath}`,
    userId,
  );
  try {
    await checkHistory(owner);
  } finally {
    await owner.close();
  }
  console.log(
    "Cold signed history retained only the ordinary posts after personal reminder delivery.",
  );
}

export async function checkOwnReminderReceipts(origin: string, userId: string) {
  const owner = await openAccountRestConnection(
    `${origin}${fixture.ownerPath}`,
    userId,
  );
  const deadline = AbortSignal.timeout(18000);
  let heldResult: Promise<unknown> | undefined;
  let retired: unknown;
  let interruptedByRetirement = false;
  try {
    check(
      await owner.refreshWorkspaceServerPolicy(),
      "The signed reminder route is unavailable",
    );
    await owner.refreshChannelHistory(latest);
    await checkHistory(owner);
    const initial = new AbortController();
    const pending = waiting();
    let interrupted = false;
    const observing = owner.observeChannelEvents(
      async (notice, signal) => {
        check(
          notice.kind === "ownPostReminderReceipt",
          "Expected the held reminder",
        );
        compare(notice, fixture.first, fixture.reply, "", "sender.one");
        const abort = cancelled(signal);
        pending.reach();
        await abort;
        interrupted = signal.aborted;
      },
      AbortSignal.any([deadline, initial.signal]),
    );
    try {
      await Promise.race([pending.reached, observing]);
      deadline.throwIfAborted();
    } finally {
      initial.abort();
      await observing;
    }
    check(
      interrupted,
      "Closing the observer left its reminder application live",
    );

    const dealt = waiting();
    const receipts: Receipt[] = [];
    let marker = false;
    heldResult = owner
      .observeChannelEvents(async (notice, signal) => {
        if (notice.kind === "posts") {
          check(
            notice.changes.length === 1 &&
              notice.changes[0]?.postId === fixture.cutoff,
            "A personal receipt was published as ordinary history",
          );
          marker = true;
          return;
        }
        check(
          notice.kind === "ownPostReminderReceipt",
          "Unexpected signed reminder fixture notice",
        );
        if (notice.receiptId === fixture.retiring) {
          const abort = cancelled(signal);
          dealt.reach();
          await abort;
          interruptedByRetirement = signal.aborted;
          return;
        }
        receipts.push(notice);
      }, deadline)
      .catch((error: unknown) => error);
    await Promise.race([dealt.reached, heldResult]);
    deadline.throwIfAborted();
    check(
      marker && receipts.length === 3,
      "A duplicate or unrelated reminder reached the window",
    );
    compare(receipts[0], fixture.first, fixture.reply, "", "sender.one");
    compare(receipts[1], fixture.second, fixture.reply, "", "sender.one");
    compare(receipts[2], fixture.team, fixture.root, "gold__team");
    await checkHistory(owner);
  } finally {
    await owner.close();
    retired = await heldResult;
  }
  check(
    retired === "cancelled" && interruptedByRetirement,
    "The retired account kept its held receipt alive",
  );

  const peer = await openAccountRestConnection(
    `${origin}${fixture.peerPath}`,
    fixture.peer,
  );
  const next = new AbortController();
  const received: Receipt[] = [];
  try {
    check(
      await peer.refreshWorkspaceServerPolicy(),
      "The peer's signed route is unavailable",
    );
    await peer.observeChannelEvents(
      async (notice) => {
        if (notice.kind === "posts") {
          check(
            notice.changes.length === 1 &&
              notice.changes[0]?.postId === fixture.cutoff,
            "Unexpected post address in the replacement stream",
          );
          next.abort();
          return;
        }
        check(
          notice.kind === "ownPostReminderReceipt",
          "Unexpected replacement account notice",
        );
        received.push(notice);
      },
      AbortSignal.any([deadline, next.signal]),
    );
    deadline.throwIfAborted();
    check(
      received.length === 1,
      "The new login inherited the previous deduplication or delivery scope",
    );
    compare(received[0], fixture.first, fixture.root, "gold__team");
    check(
      (await peer.readSavedPost(fixture.channel, fixture.first)) === null,
      "The peer stored an ephemeral receipt",
    );
  } finally {
    await peer.close();
  }
}
