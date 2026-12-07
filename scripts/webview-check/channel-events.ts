import { invoke } from "@tauri-apps/api/core";
import { isAndroid } from "../../src/build-platform.ts";
import type {
  ChannelPostChange,
  PostNotificationMetadata,
} from "../../src/mattermost/account-channel-events.ts";
import type { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;
const channelId = "b".repeat(26);
const firstPost = "1".padStart(26, "0");
const noAudience = { mentioned: false, following: false };
const noFiles = { image: false, otherFile: false };
const expectedReplay: {
  kind: ChannelPostChange["kind"];
  id: number;
  audience?: Extract<ChannelPostChange, { kind: "created" }>["audience"];
  notification?: PostNotificationMetadata;
}[] = [
  { kind: "edited", id: 1 },
  {
    kind: "created",
    id: 2,
    audience: { mentioned: null, following: true },
    notification: {
      ...noFiles,
      channelKind: "O",
      channelDisplayName: "Releases",
      senderName: "Build Bot",
    },
  },
  { kind: "edited", id: 2 },
  { kind: "deleted", id: 2 },
  {
    kind: "created",
    id: 5,
    audience: { mentioned: true, following: false },
    notification: {
      channelDisplayName: "Untrusted partial fields",
      image: true,
    },
  },
  { kind: "created", id: 6, audience: noAudience, notification: noFiles },
  ...(
    [
      { channelKind: "O", channelDisplayName: "Releases" },
      { channelKind: "P", channelDisplayName: "Private room" },
      { channelKind: "D", channelDisplayName: "@sender" },
      { channelKind: "G", channelDisplayName: "alpha, reader, sender" },
      { otherFile: true },
      { image: true, otherFile: true },
      { image: true, otherFile: true },
    ] satisfies PostNotificationMetadata[]
  ).map((metadata, index) => ({
    kind: "created" as const,
    id: index + 8,
    audience: noAudience,
    notification: { ...noFiles, senderName: "@sender", ...metadata },
  })),
  {
    kind: "created",
    id: 15,
    audience: noAudience,
    notification: {
      ...noFiles,
      channelKind: "O",
      channelDisplayName: "Releases",
      senderName: "@webhook-owner",
    },
  },
  ...Array.from({ length: 25 }, (_, index) => ({
    kind: "edited" as const,
    id: index + 16,
  })),
];
type Write = { kind: "applied" | "superseded" };

async function begin(account: Account) {
  return invoke<number>("begin_channel_history_load", {
    rid: account.rid,
    channelId,
  });
}

async function prepareDeletion(account: Account) {
  const result = await invoke<Write>("store_channel_history_page", {
    rid: account.rid,
    load: await begin(account),
    page: {
      channelId,
      collapsedThreads: false,
      source: { kind: "latest" },
      order: [firstPost],
      changes: [
        {
          kind: "save",
          id: firstPost,
          userId: "Abc01234567890123456789012",
          channelId,
          rootId: null,
          createAt: 101,
          updateAt: 101,
          editAt: 0,
          type: "",
          message: "Retained zero-delete-at fixture post",
          messageSource: null,
          hashtags: "",
          isPinned: false,
        },
      ],
      prevPostId: "",
      nextPostId: "",
      firstInaccessiblePostTime: 0,
    },
  });
  if (result.kind !== "applied")
    throw Error("Could not store the deletion fixture");
}

async function remove(
  account: Account,
  change: ChannelPostChange,
  channel: string,
) {
  return invoke<Write>("store_channel_history_changes", {
    rid: account.rid,
    load: await begin(account),
    changes: [{ kind: "remove", id: change.postId, channelId: channel }],
  });
}

function checkAddress(change: ChannelPostChange) {
  if (
    Object.keys(change).sort().join() !==
      (change.kind === "created"
        ? "audience,channelId,kind,notification,postId,rootId"
        : "channelId,kind,postId,rootId") ||
    change.channelId !== channelId ||
    change.rootId !== null
  )
    throw Error("invalid post address");
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

export async function checkWindowEvents(
  account: Account,
  other: Account,
  route: (allowed: boolean) => Promise<void>,
  releaseNextPost: () => Promise<void>,
) {
  await prepareDeletion(account);
  const entered = deferred(),
    cancelled = deferred();
  const owner = new AbortController();
  const neighbor = new AbortController();
  const isolated = other.observeChannelEvents(async () => {
    throw Error("The notice reached a different signed installation");
  }, neighbor.signal);
  const previousOnline = Object.getOwnPropertyDescriptor(navigator, "onLine");
  function setOnline(online: boolean) {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: online,
    });
    window.dispatchEvent(new Event(online ? "online" : "offline"));
  }
  let replayedCount = 0;
  let largest = 0,
    applying = false,
    first = true,
    reconciled = false,
    appliedRead = false,
    updatedThread = false,
    changedFollowing = false;
  const earlyPost = deferred();
  const apply: Parameters<Account["observeChannelEvents"]>[0] = async (
    notice,
    signal,
  ) => {
    if (notice.kind === "postActivity" && isAndroid) {
      if (notice.channelIds.includes(channelId)) earlyPost.resolve();
      return;
    }
    if (notice.kind === "followedThreadsChanged") {
      if (!isAndroid && applying)
        throw Error("overlapping account notifications");
      if (notice.change === "following") {
        if (
          !updatedThread ||
          changedFollowing ||
          reconciled ||
          notice.threadId !== "t".repeat(26) ||
          notice.following !== false
        )
          throw Error(
            "Unexpected thread subscription before queue replacement",
          );
        changedFollowing = true;
        return;
      }
      if (
        (!isAndroid && !appliedRead) ||
        updatedThread ||
        reconciled ||
        notice.change !== "updated"
      )
        throw Error(
          "Unexpected followed thread update before queue replacement",
        );
      updatedThread = true;
      return;
    }
    if (applying) throw Error("overlapping account notifications");
    applying = true;
    try {
      if (notice.kind === "ownReadChange") {
        if (
          appliedRead ||
          reconciled ||
          replayedCount !== expectedReplay.length ||
          notice.scope !== "channelThreads" ||
          notice.channelId !== channelId ||
          notice.timestamp !== 4100
        )
          throw Error("Unexpected personal read before queue replacement");
        appliedRead = true;
        return;
      }
      if (notice.kind === "reconcile") {
        if (
          !appliedRead ||
          !changedFollowing ||
          replayedCount !== expectedReplay.length ||
          reconciled
        )
          throw Error("misplaced reconciliation");
        reconciled = true;
        return;
      }
      if (notice.kind !== "posts")
        throw Error("unexpected membership in the replayed-post fixture");
      if (!notice.changes.length || notice.changes.length > 32)
        throw Error("invalid burst size");
      largest = Math.max(largest, notice.changes.length);
      for (const change of notice.changes) {
        checkAddress(change);
        if (first) {
          if (change.kind !== "edited" || change.postId !== firstPost)
            throw Error("wrong pending frame");
          first = false;
          entered.resolve();
          await new Promise<void>((done) =>
            signal.addEventListener("abort", () => done(), { once: true }),
          );
          cancelled.resolve();
          return;
        }
        if (reconciled) {
          if (
            change.kind !== "deleted" ||
            replayedCount !== expectedReplay.length ||
            largest < 2
          )
            throw Error("missing batched edits or deletion");
          await remove(account, change, "z".repeat(26));
          throw Error("The invalid SQLite history write was accepted");
        }
        const expected = expectedReplay[replayedCount++];
        if (
          !expected ||
          change.kind !== expected.kind ||
          change.postId !== String(expected.id).padStart(26, "0")
        )
          throw Error("lost, unordered or duplicate replayed post");
        if (change.kind === "created") {
          const audience = expected.audience;
          if (
            !audience ||
            Object.keys(change.audience).sort().join() !==
              "following,mentioned" ||
            change.audience.mentioned !== audience.mentioned ||
            change.audience.following !== audience.following
          )
            throw Error("wrong signed recipient audience");
          const metadata = expected.notification;
          if (!metadata || !change.notification)
            throw Error("missing signed notification metadata");
          const fields = Object.keys(
            metadata,
          ) as (keyof PostNotificationMetadata)[];
          if (
            Object.keys(change.notification).length !== fields.length ||
            fields.some(
              (field) => change.notification[field] !== metadata[field],
            )
          )
            throw Error(
              `wrong signed notification metadata for fixture ${expected.id}`,
            );
        }
      }
    } finally {
      applying = false;
    }
  };
  const observed = account.observeChannelEvents(
    apply,
    owner.signal,
    undefined,
    undefined,
    undefined,
    isAndroid ? () => channelId : undefined,
  );
  let phase = "receive the first edit";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(Error("WebView event subscription did not " + phase)),
      14000,
    );
  });
  try {
    await Promise.race([entered.promise, observed, isolated, timeout]);
    if (isAndroid) {
      phase = "project the next post before acknowledging history";
      await Promise.race([
        releaseNextPost().then(() => earlyPost.promise),
        observed,
        timeout,
      ]);
    }
    phase = "cancel the pending edit";
    setOnline(false);
    await Promise.race([cancelled.promise, observed, timeout]);
    await route(false);
    setOnline(true);
    phase = "apply the replay and reconcile";
    await route(true);
    try {
      await Promise.race([observed, timeout]);
    } catch (error) {
      if (error !== "invalid_history_request") throw error;
      if (!(await account.readSavedPost(channelId, firstPost)))
        throw Error("The failed apply removed the stored post");
      if (
        await account.readPermalinkPost(
          channelId,
          firstPost,
          false,
          owner.signal,
        )
      )
        throw Error("A failed consumer exposed a deleted source quote");
      phase = "repeat the unconfirmed deletion";
      const replayed = deferred();
      const retry = account.observeChannelEvents(async (notice) => {
        if (notice.kind !== "posts" || notice.changes.length !== 1)
          throw Error("unexpected notice on explicit retry");
        const [change] = notice.changes;
        checkAddress(change);
        if (change.kind !== "deleted" || change.postId !== firstPost)
          throw Error("explicit retry skipped the unconfirmed deletion");
        if (
          (await remove(account, change, change.channelId)).kind !==
            "applied" ||
          (await account.readSavedPost(channelId, firstPost))
        )
          throw Error(
            "A deleted event with zero delete_at did not remove the cached post",
          );
        replayed.resolve();
      }, owner.signal);
      try {
        await Promise.race([
          replayed.promise,
          retry.then(() => {
            throw Error("retry ended before redelivery");
          }),
          timeout,
        ]);
      } finally {
        owner.abort();
        await retry;
      }
      return;
    }
    throw Error("lost consumer failure");
  } finally {
    clearTimeout(timer);
    owner.abort();
    neighbor.abort();
    if (previousOnline)
      Object.defineProperty(navigator, "onLine", previousOnline);
    else Reflect.deleteProperty(navigator, "onLine");
    await isolated;
  }
}
