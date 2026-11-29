import { invoke } from "@tauri-apps/api/core";
import {
  openAccountRestConnection,
  openNativeRestConnection,
} from "../../src/mattermost/native-rest.ts";
import type { ObservedOriginal } from "../../src/mattermost/observed-original.ts";
import type { OriginalProgress } from "../../src/mattermost/original-acquisition.ts";

type Signed = Awaited<ReturnType<typeof openAccountRestConnection>>;
const known = "k".repeat(26),
  size = 2n * 1024n * 1024n + 9n;
function check(condition: unknown, caseName: string): asserts condition {
  if (!condition) throw Error(`original acquisition: ${caseName}`);
}
function gate() {
  let done!: () => void;
  const promise = new Promise<void>((resolve) => {
    done = resolve;
  });
  return { promise, done };
}
async function denied(request: Promise<unknown>, kind: string) {
  try {
    await request;
  } catch (error) {
    check(
      typeof error === "object" &&
        error !== null &&
        "kind" in error &&
        error.kind === kind,
      "unexpected rejection " + kind,
    );
    if (kind === "server")
      check(
        "history_limited" in error &&
          error.history_limited === true &&
          "error" in error &&
          typeof error.error === "object" &&
          error.error !== null &&
          "status_code" in error.error &&
          error.error.status_code === 403,
        "retention refusal",
      );
    return;
  }
  throw Error("expected original refusal");
}

async function checkObservedOriginal(
  account: Signed,
  otherAccount: Signed,
  control: (phase: string) => Promise<void>,
) {
  const id = "v".repeat(26);
  const busy = gate();
  let fail!: (error: Error) => void;
  const failure = new Promise<never>((_, reject) => {
    fail = reject;
  });
  function healthy(state: ObservedOriginal, mayCancel = false) {
    if (
      state.status === "failed" ||
      state.status === "busy" ||
      state.status === "closed" ||
      (!mayCancel && state.status === "cancelled")
    ) {
      fail(Error(`observed native acquisition ${state.status}`));
    }
  }
  const wait = (work: Promise<void>) => Promise.race([work, failure]);
  const missing = gate(),
    partial = gate(),
    complete = gate(),
    disk = gate();
  let last = 0n,
    detachedNotifications = 0;
  const first = account.observeOriginal(id, (state) => {
    healthy(state);
    if (state.status === "missing") missing.done();
    if (state.status === "receiving" && state.writtenBytes > 0n) {
      last = state.writtenBytes;
      partial.done();
    }
    detachedNotifications++;
  });
  const second = account.observeOriginal(id, () => {});
  const other = otherAccount.observeOriginal(id, (state) => {
    if (state.status === "busy") busy.done();
    else healthy(state);
  });
  await wait(missing.promise);
  first.start();
  second.start();
  await wait(partial.promise);
  check(last < size, "a partial original reported its written bytes");
  check(!(await account.hasCachedOriginal(id)), "partial file is absent");
  other.cancel();
  other.start();
  await wait(busy.promise);
  other.close();
  first.close();
  second.close();
  const detachedCount = detachedNotifications;
  let resumed = false;
  const third = account.observeOriginal(id, (state) => {
    if (
      state.status === "receiving" &&
      state.writtenBytes === last &&
      state.totalBytes === size
    ) {
      resumed = true;
    }
  });
  check(resumed, "active reader resumed with the measured progress");
  third.close();
  await control("release-observed");
  const finish = account.observeOriginal(id, (state) => {
    healthy(state);
    if (state.status === "ready") complete.done();
  });
  await wait(complete.promise);
  finish.close();
  let inspected = false;
  const renewed = account.observeOriginal(id, (state) => {
    if (state.status === "checking") inspected = true;
    healthy(state);
    if (state.status === "ready") disk.done();
  });
  check(inspected, "a later open rechecks the original on disk");
  await wait(disk.promise);
  renewed.close();
  check(
    detachedNotifications === detachedCount,
    "detached reader received a notification",
  );
  const aborted = gate(),
    written = gate(),
    retried = gate();
  const otherId = "y".repeat(26);
  const initiator = account.observeOriginal(otherId, (state) => {
    healthy(state, true);
    if (state.status === "receiving" && state.writtenBytes > 0n) written.done();
    if (state.status === "cancelled") aborted.done();
    if (state.status === "ready") retried.done();
  });
  initiator.start();
  await wait(written.promise);
  const observer = account.observeOriginal(otherId, (state) =>
    healthy(state, true),
  );
  observer.cancel();
  initiator.start();
  await wait(aborted.promise);
  await control("closed-y");
  check(
    !(await account.hasCachedOriginal(otherId)),
    "cancel from second reader left no original",
  );
  initiator.start();
  await wait(retried.promise);
  check(await account.hasCachedOriginal(otherId), "explicit retry completes");
  initiator.close();
  observer.close();
}

export async function checkOriginalAcquisition(origin: string, user: string) {
  const base = `${origin}/original-acquisition`;
  const [account, peer, guest, other] = await Promise.all([
    openAccountRestConnection(base, user),
    openAccountRestConnection(`${origin}/original-acquisition-peer`, user),
    openNativeRestConnection(base),
    openAccountRestConnection(base, user),
  ]);
  try {
    await exerciseOriginals(account, peer, guest, other);
  } finally {
    await Promise.all([
      account.close(),
      peer.close(),
      guest.close(),
      other.close().catch((error) => {
        if (error !== "unknown_connection") throw error;
      }),
    ]);
  }
}

async function exerciseOriginals(
  account: Signed,
  peer: Signed,
  guest: Awaited<ReturnType<typeof openNativeRestConnection>>,
  other: Signed,
) {
  const control = async (phase: string) => {
    const response = await account.fetchApi(
      `${account.basePath}/api/v4/system/ping?original-check=${phase}`,
    );
    check(response.ok, "synchronize fixture");
    await response.text();
  };
  const rejectPresence = async (
    request: Promise<unknown>,
    expected: string,
  ) => {
    const rejection = await request.catch((error: unknown) => error);
    check(rejection === expected, `local presence rejection ${expected}`);
  };
  await control("start");
  check(
    !("acquireOriginal" in guest) &&
      !("hasCachedOriginal" in guest) &&
      !("observeOriginal" in guest),
    "anonymous API",
  );
  await rejectPresence(
    invoke("has_cached_original", { rid: guest.rid, fileId: known }),
    "session_unavailable",
  );
  await rejectPresence(
    account.hasCachedOriginal("invalid"),
    "invalid_history_request",
  );
  check(!(await account.hasCachedOriginal(known)), "initial miss");
  await denied(
    invoke("prepare_original_acquisition", { rid: guest.rid, fileId: known }),
    "transport",
  );
  check(
    (await account.acquireOriginal(known, { signal: AbortSignal.abort() }))
      .status === "cancelled",
    "pre-cancel",
  );
  await checkObservedOriginal(account, other, control);
  const seen: OriginalProgress[] = [];
  const first = gate();
  const fetching = account.acquireOriginal(known, {
    onProgress: (progress) => {
      seen.push(progress);
      first.done();
    },
  });
  await first.promise;
  check(
    seen[0].totalBytes === size &&
      seen[0].writtenBytes > 0n &&
      seen[0].writtenBytes < size,
    "measured partial bytes",
  );
  check(!(await account.hasCachedOriginal(known)), "partial is not present");
  await control("release-known");
  const complete = await fetching;
  check(complete.status === "ready" && complete.size === size, "complete size");
  check(
    seen.every(
      (value, i) =>
        value.totalBytes === size &&
        (!i || value.writtenBytes > seen[i - 1].writtenBytes),
    ),
    "monotonic progress",
  );
  check(await account.hasCachedOriginal(known), "ready original is present");
  check(!(await peer.hasCachedOriginal(known)), "independent account misses");
  const streams: OriginalProgress[] = [];
  const firstUnknown = gate();
  const pendingChunked = account.acquireOriginal("u".repeat(26), {
    onProgress: (p) => {
      streams.push(p);
      firstUnknown.done();
    },
  });
  await firstUnknown.promise;
  await control("release-unknown");
  const chunked = await pendingChunked;
  check(
    chunked.status === "ready" &&
      chunked.size === 8n &&
      streams.every((p) => p.totalBytes === null),
    "unknown length",
  );
  const empty = await account.acquireOriginal("z".repeat(26));
  check(empty.status === "ready" && empty.size === 0n, "empty file");
  check(
    await account.hasCachedOriginal("z".repeat(26)),
    "empty original is present",
  );
  const attempted = await invoke<number>("prepare_original_acquisition", {
    rid: account.rid,
    fileId: known,
  });
  await denied(
    invoke("receive_original_acquisition", {
      rid: other.rid,
      operation: attempted,
      progress: null,
    }),
    "connection",
  );
  await invoke("cancel_original_acquisition", {
    rid: other.rid,
    operation: attempted,
  });
  const stillOwn = await invoke<{ status: string }>(
    "receive_original_acquisition",
    {
      rid: account.rid,
      operation: attempted,
      progress: null,
    },
  );
  check(
    stillOwn.status === "ready",
    "another owner cannot consume or cancel the operation",
  );
  for (const stage of ["s", "c", "o"]) {
    const controller = new AbortController();
    const update = gate();
    let count = 0;
    const owner = stage === "o" ? other : account;
    const id = stage.repeat(26);
    const waiting = owner.acquireOriginal(id, {
      signal: controller.signal,
      onProgress: () => {
        count++;
        update.done();
      },
    });
    await control("started-" + stage);
    if (stage !== "s") await update.promise;
    if (stage === "c")
      check(
        (await other.acquireOriginal(id)).status === "busy",
        "independent writer reservation",
      );
    if (stage === "o") await owner.close();
    else controller.abort();
    check(
      (await waiting).status === "cancelled",
      "in-flight cancellation " + stage,
    );
    const stopped = count;
    await control("closed-" + stage);
    check(count === stopped, "late progress");
    check(
      !(await account.hasCachedOriginal(id)),
      "cancelled original is absent",
    );
    if (stage === "o")
      await rejectPresence(other.hasCachedOriginal(id), "unknown_connection");
    if (stage === "c") {
      const retried = await account.acquireOriginal(id);
      check(
        retried.status === "ready" && retried.size === 5n,
        "retry starts at byte zero",
      );
    }
  }
  if (navigator.userAgent.includes("Android")) {
    await control("deny-mobile");
    await denied(
      account.acquireOriginal("d".repeat(26)),
      "mobile_download_disabled",
    );
  }
  await denied(account.acquireOriginal("f".repeat(26)), "server");
  await denied(account.acquireOriginal("t".repeat(26)), "transport");
  await denied(peer.acquireOriginal(known), "server");
  const revoked = await openAccountRestConnection(
    peer.basePath,
    "Abc01234567890123456789012",
  );
  try {
    let progress = 0;
    const interrupted = revoked.acquireOriginal("r".repeat(26), {
      onProgress: () => {
        progress++;
      },
    });
    await control("started-r");
    const removal = await peer.signOutOnDevice().catch((cause) => {
      throw new Error(
        `retire another connection of the same login: ${String(cause)}`,
        {
          cause,
        },
      );
    });
    check(removal === "removed", "the active login is removed on this device");
    check(
      (await interrupted).status === "cancelled",
      "rotated owner's late result",
    );
    const stopped = progress;
    await control("closed-r");
    check(progress === stopped, "retired owner's late progress");
    await rejectPresence(revoked.hasCachedOriginal(known), "cancelled");
  } finally {
    await revoked.close();
  }
  const cached = await account.acquireOriginal(known, {
    onProgress: () => {
      throw Error("cache hit produced intermediate traffic");
    },
  });
  check(
    cached.status === "ready" && cached.size === size,
    "cache hit after competing account",
  );
  await control("finish");
}

export async function checkColdOriginalAcquisition(root: string, user: string) {
  const account = await openAccountRestConnection(
    `${root}/original-acquisition`,
    user,
  );
  try {
    check(await account.hasCachedOriginal(known), "offline restart hit");
    check(
      await account.hasCachedOriginal("v".repeat(26)),
      "observed original survived restart",
    );
    check(
      !(await account.hasCachedOriginal("m".repeat(26))),
      "offline restart miss",
    );
    const receipt = await account.acquireOriginal(known);
    check(
      receipt.status === "ready" && receipt.size === size,
      "cold account hit",
    );
  } finally {
    await account.close();
  }
}
