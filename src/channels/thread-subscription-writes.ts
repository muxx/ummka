type Observation = {
  following?: boolean;
  sawUnfollow?: boolean;
  laterFollow?: boolean;
};
type Removal = {
  teamId: string;
  channelId: string;
  lastReplyAt?: number;
  observedMissing: boolean;
  sawUnfollow: boolean;
  laterFollow: boolean;
  observation: number;
};

type UnreadTotals = { totalUnreadThreads: number; totalUnreadMentions: number };
type TotalsProjection = {
  before: UnreadTotals;
  removals: Map<string, number>;
  retried: boolean;
};
type ReadFollowing = (
  id: string,
  channelId: string,
  signal: AbortSignal,
) => Promise<boolean | undefined>;

function sameTotals(a: UnreadTotals, b: UnreadTotals) {
  return (
    a.totalUnreadThreads === b.totalUnreadThreads &&
    a.totalUnreadMentions === b.totalUnreadMentions
  );
}

type Operation = (
  check: boolean,
  observation: () => Observation,
) => Promise<"check" | undefined>;
type Confirmation = (
  id: string,
  following: boolean,
  source: "command" | "list",
) => Promise<void> | undefined;

function openSubscriptionWrites(lifetime?: AbortSignal) {
  const writes = new Map<
    string,
    {
      pending: boolean;
      checking: boolean;
      observation: Observation;
      retry?: Operation;
    }
  >();
  const unfollowed = new Map<string, Removal>();
  const teamTotals = new Map<string, TotalsProjection>();
  const listeners = new Set<() => void>();
  const confirmations = new Set<Confirmation>();
  const publish = () => {
    for (const listener of listeners) listener();
  };
  function restore(id: string) {
    unfollowed.delete(id);
    for (const [teamId, projection] of teamTotals) {
      if (projection.removals.delete(id) && !projection.removals.size)
        teamTotals.delete(teamId);
    }
  }
  function restoreFromList(id: string) {
    restore(id);
    for (const listener of confirmations) void listener(id, true, "list");
  }
  async function run(id: string, operation: Operation, retainRetry = false) {
    const previous = writes.get(id);
    if (
      lifetime?.aborted ||
      previous?.pending ||
      (previous?.retry && !retainRetry)
    )
      return;
    const state = {
      pending: true,
      checking: !!previous?.retry,
      observation: previous?.observation ?? {},
      retry: retainRetry ? operation : undefined,
    };
    writes.set(id, state);
    publish();
    let result: "check" | undefined;
    try {
      result = await operation(!!previous, () => state.observation);
    } finally {
      if (result === "check" && retainRetry && !lifetime?.aborted) {
        state.pending = false;
        state.checking = true;
      } else writes.delete(id);
      publish();
    }
  }
  return {
    run,
    retryUnfollow(id: string) {
      const retry = writes.get(id)?.retry;
      return retry && run(id, retry, true);
    },
    state(id: string) {
      const state = writes.get(id);
      return state?.pending ? "pending" : state ? "check" : "ready";
    },
    observe(id: string, following: boolean) {
      const entry = writes.get(id);
      if (entry) {
        const sawUnfollow = !following || entry.observation.sawUnfollow;
        entry.observation = {
          following,
          sawUnfollow,
          laterFollow: following && sawUnfollow,
        };
      }
      const removal = unfollowed.get(id);
      if (!removal) return true;
      removal.observation++;
      if (!following) removal.sawUnfollow = true;
      removal.laterFollow = following && removal.sawUnfollow;
      // The WebSocket event alone has no version to compare with the DELETE.
      return !following;
    },
    hiddenCheckState(visible: ReadonlySet<string>) {
      const checks = [...writes].filter(
        ([id, state]) => state.checking && !visible.has(id),
      );
      return checks.some(([, state]) => !state.pending)
        ? "ready"
        : checks.length
          ? "pending"
          : "none";
    },
    retryHiddenChecks(visible: ReadonlySet<string>) {
      return Promise.all(
        [...writes].flatMap(([id, state]) =>
          state.checking && !state.pending && state.retry && !visible.has(id)
            ? [run(id, state.retry, true)]
            : [],
        ),
      );
    },
    startList(teamId: string) {
      const receipts = new Map(
        [...unfollowed].map(([id, receipt]) => [
          id,
          {
            receipt,
            observation: receipt.observation,
            restorable: receipt.observedMissing || receipt.laterFollow,
          },
        ]),
      );
      const seen = new Set<string>();
      let oldest = Infinity;
      return {
        observe(id: string, lastReplyAt: number) {
          seen.add(id);
          oldest = Math.min(oldest, lastReplyAt);
          const entry = receipts.get(id);
          if (
            entry?.restorable &&
            entry.receipt === unfollowed.get(id) &&
            entry.observation === entry.receipt.observation
          )
            restoreFromList(id);
        },
        complete(hasContinuation: boolean) {
          for (const [id, { receipt }] of receipts) {
            if (
              receipt.teamId === teamId &&
              unfollowed.get(id) === receipt &&
              !seen.has(id) &&
              (!hasContinuation ||
                (receipt.lastReplyAt !== undefined &&
                  oldest < receipt.lastReplyAt))
            )
              receipt.observedMissing = true;
          }
        },
      };
    },
    async checkAbsences(
      teamId: string,
      read: ReadFollowing,
      signal: AbortSignal,
    ) {
      for (const [id, receipt] of unfollowed) {
        if (signal.aborted) return;
        if (receipt.teamId !== teamId || receipt.observedMissing) continue;
        const observation = receipt.observation;
        const following = await read(id, receipt.channelId, signal).catch(
          () => undefined,
        );
        if (
          following === false &&
          !signal.aborted &&
          receipt === unfollowed.get(id) &&
          observation === receipt.observation
        )
          receipt.observedMissing = true;
      }
    },
    rememberBoundary(id: string, teamId: string, lastReplyAt: number) {
      const receipt = unfollowed.get(id);
      if (receipt?.teamId === teamId) receipt.lastReplyAt = lastReplyAt;
    },
    reconcileHeader(id: string, following: boolean) {
      const receipt = unfollowed.get(id);
      if (!following || !receipt) return following;
      if (!receipt.laterFollow && !receipt.observedMissing) return false;
      restore(id);
      return true;
    },
    isUnfollowing: (id: string) => !!writes.get(id)?.retry,
    isUnfollowed: (id: string) => unfollowed.has(id),
    confirmFollow: restore,
    pendingUnread(teamId: string, value: UnreadTotals) {
      const projection = teamTotals.get(teamId);
      if (!projection) return [];
      const repeatsPreviousTotal = sameTotals(value, projection.before);
      return [...projection.removals]
        .filter(
          ([id]) =>
            repeatsPreviousTotal || !unfollowed.get(id)?.observedMissing,
        )
        .map(([, mentions]) => mentions);
    },
    teamTotals(teamId: string) {
      return teamTotals.get(teamId);
    },
    rememberUnread(
      teamId: string,
      id: string,
      before: UnreadTotals,
      mentions: number,
    ) {
      const projection = teamTotals.get(teamId) ?? {
        before,
        removals: new Map<string, number>(),
        retried: false,
      };
      if (projection.removals.has(id)) return;
      projection.removals.set(id, mentions);
      projection.retried = false;
      teamTotals.set(teamId, projection);
    },
    reconcileTotals(
      teamId: string,
      projection: TotalsProjection,
      value: UnreadTotals,
    ) {
      if (projection !== teamTotals.get(teamId)) return false;
      if (
        sameTotals(value, projection.before) ||
        [...projection.removals.keys()].some(
          (id) => !unfollowed.get(id)?.observedMissing,
        )
      )
        return true;
      teamTotals.delete(teamId);
      return false;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onConfirmation(listener: Confirmation) {
      confirmations.add(listener);
      return () => {
        confirmations.delete(listener);
      };
    },
    async confirm(
      id: string,
      following: boolean,
      teamId: string,
      channelId: string,
    ) {
      if (lifetime?.aborted) return;
      if (following) restore(id);
      else
        unfollowed.set(id, {
          teamId,
          channelId,
          observedMissing: false,
          sawUnfollow: writes.get(id)?.observation.sawUnfollow ?? false,
          laterFollow: false,
          observation: 0,
        });
      await Promise.all(
        [...confirmations].map((listener) =>
          listener(id, following, "command"),
        ),
      );
    },
  };
}

const accounts = new WeakMap<
  object,
  ReturnType<typeof openSubscriptionWrites>
>();

export function threadSubscriptionWrites(account: { lifetime?: AbortSignal }) {
  const key = account.lifetime ?? account;
  let writes = accounts.get(key);
  if (!writes) {
    writes = openSubscriptionWrites(account.lifetime);
    accounts.set(key, writes);
  }
  return writes;
}
