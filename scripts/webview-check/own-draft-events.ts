import type { ChannelEventNotice } from "../../src/mattermost/account-channel-events.ts";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

const channelId = "c".repeat(26);
const rootId = "r".repeat(26);
const otherRootId = "w".repeat(26);

function scheduled(
  change: "upserted" | "deleted",
  reply = false,
): ChannelEventNotice {
  return {
    kind: "ownScheduledPostChange",
    change,
    scheduledPostId: (reply ? "s" : "n").repeat(26),
    channelId: "k".repeat(26),
    rootId: reply ? rootId : null,
  };
}

function post(
  number: number,
  root: string | null = null,
  authorId?: string,
): ChannelEventNotice {
  return {
    kind: "posts",
    changes: [
      {
        kind: "created",
        audience: { mentioned: false, following: false },
        notification: { image: false, otherFile: false },
        channelId,
        postId: String(number).padStart(26, "0"),
        rootId: root,
        ...(authorId && { authorId }),
      },
    ],
  };
}

function typing(userId: string, root: string | null): ChannelEventNotice {
  return { kind: "typing", channelId, userId, rootId: root, ageMs: 0 };
}

function compare(
  received: ChannelEventNotice[],
  expected: ChannelEventNotice[],
) {
  // Object key order is an IPC detail.
  const keys = [
    "kind",
    "change",
    "channelId",
    "userId",
    "authorId",
    "audience",
    "mentioned",
    "following",
    "teamId",
    "rootId",
    "changes",
    "postId",
    "scheduledPostId",
  ];
  const stripped = (notices: ChannelEventNotice[]) =>
    JSON.stringify(notices, keys);
  const actual = stripped(received);
  if (actual !== stripped(expected))
    throw Error(`Unexpected signed draft event sequence: ${actual}`);
  for (const notice of received) {
    if (
      notice.kind === "typing" &&
      (!Number.isSafeInteger(notice.ageMs) || notice.ageMs < 0)
    )
      throw Error("Typing event IPC must report a monotonic age");
    if (
      notice.kind === "ownDraftChange" &&
      Object.keys(notice).sort().join() !== "change,channelId,kind,rootId"
    )
      throw Error("Draft event IPC exposed more than its address");
    if (
      notice.kind === "ownScheduledPostChange" &&
      Object.keys(notice).sort().join() !==
        "change,channelId,kind,rootId,scheduledPostId"
    )
      throw Error("Scheduled post event IPC exposed more than its address");
  }
}

export async function checkOwnDraftEvents(
  origin: string,
  ownerId: string,
  peerId: string,
) {
  const owner = await openAccountRestConnection(
    `${origin}/draft-event-window`,
    ownerId,
  );
  const deadline = AbortSignal.timeout(18000);
  const upsert: ChannelEventNotice = {
    kind: "ownDraftChange",
    change: "upserted",
    channelId,
    rootId: null,
  };
  const deleted: ChannelEventNotice = {
    kind: "ownDraftChange",
    change: "deleted",
    channelId,
    rootId,
  };
  let heldResult: Promise<unknown> | undefined;
  let retirement: unknown;
  let interruptedSchedule = false;
  try {
    if (!(await owner.refreshWorkspaceServerPolicy()))
      throw Error("Could not prepare the owner's signed event route");
    const location = { channelId, rootId };
    const before = await owner.readDraft(location);
    const saved = await owner.saveDraft({
      ...location,
      expectedRevision: before.revision,
      message: "Keep this local draft through remote deletion",
    });
    if (saved.kind !== "saved") throw Error("Could not save the fixture draft");
    const initial = new AbortController();
    const first: ChannelEventNotice[] = [];
    let held!: () => void;
    const started = new Promise<void>((resolve) => {
      held = resolve;
    });
    let interrupted = false;
    const observing = owner.observeChannelEvents(
      async (notice, signal) => {
        first.push(notice);
        const cancelled = new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
        held();
        await cancelled;
        interrupted = signal.aborted;
      },
      AbortSignal.any([deadline, initial.signal]),
    );
    try {
      await Promise.race([started, observing]);
      deadline.throwIfAborted();
      compare(first, [upsert]);
    } finally {
      initial.abort();
      await observing;
    }
    if (!interrupted)
      throw Error("The held draft callback missed cancellation");

    const expected: ChannelEventNotice[] = [
      upsert,
      post(2),
      scheduled("upserted"),
      {
        kind: "ownChannelMembership",
        change: "joined",
        channelId,
        teamId: "t".repeat(26),
      },
      scheduled("upserted", true),
      deleted,
      scheduled("deleted", true),
      post(10),
      { kind: "reconcile" },
      post(1),
      typing(peerId, null),
      typing(peerId, rootId),
      post(6, rootId, peerId),
      typing(peerId, otherRootId),
      scheduled("upserted"),
    ];
    const evidence: ChannelEventNotice[] = [];
    let holdSchedule!: () => void;
    const heldSchedule = new Promise<void>((resolve) => {
      holdSchedule = resolve;
    });
    heldResult = owner
      .observeChannelEvents(async (notice, signal) => {
        evidence.push(notice);
        if (evidence.length !== expected.length) return;
        const cancelled = new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
        holdSchedule();
        await cancelled;
        interruptedSchedule = signal.aborted;
      }, deadline)
      .catch((error: unknown) => error);
    await Promise.race([heldSchedule, heldResult]);
    deadline.throwIfAborted();
    compare(evidence, expected);
    const local = await owner.readDraft(location);
    if (
      local.message !== saved.draft.message ||
      local.revision !== saved.draft.revision
    )
      throw Error("A draft address changed local storage");
  } finally {
    await owner.close();
    retirement = await heldResult;
  }
  if (!interruptedSchedule)
    throw Error("Retiring the login did not cancel its held schedule event");
  if (retirement === "event_stream_failed")
    throw Error("The draft stream failed while retiring the login");
  if (retirement !== "cancelled")
    throw Error("The draft stream did not report login cancellation");

  const peer = await openAccountRestConnection(
    `${origin}/draft-event-peer`,
    peerId,
  );
  try {
    if (!(await peer.refreshWorkspaceServerPolicy()))
      throw Error("Could not prepare the replacement login's event route");
    const beforeRefusal: ChannelEventNotice[] = [];
    const result = await peer
      .observeChannelEvents(async (notice) => {
        beforeRefusal.push(notice);
      }, deadline)
      .catch((error: unknown) => error);
    if (result !== "event_stream_failed")
      throw Error("The current login acknowledged a damaged draft event");
    compare(beforeRefusal, [
      scheduled("upserted", true),
      { ...upsert, rootId },
    ]);

    const resumed = new AbortController();
    const evidence: ChannelEventNotice[] = [];
    let startTyping!: () => void;
    const typingStarted = new Promise<void>((resolve) => {
      startTyping = resolve;
    });
    let interrupted = false;
    const observing = peer.observeChannelEvents(
      async (notice, signal) => {
        evidence.push(notice);
        if (notice.kind !== "typing") return;
        const cancelled = new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
        startTyping();
        await cancelled;
        interrupted = signal.aborted;
      },
      AbortSignal.any([deadline, resumed.signal]),
    );
    try {
      await Promise.race([typingStarted, observing]);
      deadline.throwIfAborted();
      compare(evidence, [deleted, post(7), typing(ownerId, rootId)]);
    } finally {
      resumed.abort();
      await observing;
    }
    if (!interrupted)
      throw Error("The held typing callback missed cancellation");
    if ((await peer.readDraft({ channelId, rootId })).revision !== null)
      throw Error(
        "The replacement login read the retired account's local draft",
      );
  } finally {
    await peer.close();
  }
}
