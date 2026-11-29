import type { ChannelEventNotice } from "../../src/mattermost/account-channel-events.ts";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

const channelId = "c".repeat(26);
const rootId = "r".repeat(26);

function post(number: number): ChannelEventNotice {
  return {
    kind: "posts",
    changes: [
      {
        kind: "created",
        channelId,
        postId: String(number).padStart(26, "0"),
        rootId: null,
      },
    ],
  };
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
    "teamId",
    "rootId",
    "changes",
    "postId",
  ];
  const stripped = (notices: ChannelEventNotice[]) =>
    JSON.stringify(notices, keys);
  const actual = stripped(received);
  if (actual !== stripped(expected))
    throw Error(`Unexpected signed draft event sequence: ${actual}`);
  for (const notice of received) {
    if (
      notice.kind === "ownDraftChange" &&
      Object.keys(notice).sort().join() !== "change,channelId,kind,rootId"
    )
      throw Error("Draft event IPC exposed more than its address");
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

    const resumed = new AbortController();
    const evidence: ChannelEventNotice[] = [];
    await owner.observeChannelEvents(
      async (notice) => {
        evidence.push(notice);
        if (evidence.length === 7) resumed.abort();
      },
      AbortSignal.any([deadline, resumed.signal]),
    );
    deadline.throwIfAborted();
    compare(evidence, [
      upsert,
      post(2),
      {
        kind: "ownChannelMembership",
        change: "joined",
        channelId,
        teamId: "t".repeat(26),
      },
      deleted,
      post(6),
      { kind: "reconcile" },
      post(1),
    ]);
    const local = await owner.readDraft(location);
    if (
      local.message !== saved.draft.message ||
      local.revision !== saved.draft.revision
    )
      throw Error("A draft address changed local storage");
  } finally {
    await owner.close();
  }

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
    compare(beforeRefusal, [{ ...upsert, rootId }]);

    const resumed = new AbortController();
    const evidence: ChannelEventNotice[] = [];
    await peer.observeChannelEvents(
      async (notice) => {
        evidence.push(notice);
        if (evidence.length === 2) resumed.abort();
      },
      AbortSignal.any([deadline, resumed.signal]),
    );
    deadline.throwIfAborted();
    compare(evidence, [deleted, post(5)]);
    if ((await peer.readDraft({ channelId, rootId })).revision !== null)
      throw Error(
        "The replacement login read the retired account's local draft",
      );
  } finally {
    await peer.close();
  }
}
