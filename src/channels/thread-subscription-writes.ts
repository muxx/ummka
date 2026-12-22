type Observation = { following?: boolean };

type Operation = (
  check: boolean,
  observation: () => Observation,
) => Promise<"check" | undefined>;
type Confirmation = (
  id: string,
  following: boolean,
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
  const unfollowed = new Map<string, { observedMissing: boolean }>();
  const listeners = new Set<() => void>();
  const confirmations = new Set<Confirmation>();
  const publish = () => {
    for (const listener of listeners) listener();
  };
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
      if (entry) entry.observation = { following };
      if (following) unfollowed.delete(id);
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
    startList() {
      const receipts = new Map(unfollowed);
      const previouslyMissing = new Set(
        [...receipts]
          .filter(([, receipt]) => receipt.observedMissing)
          .map(([id]) => id),
      );
      const seen = new Set<string>();
      return {
        observe(id: string) {
          seen.add(id);
          const current = unfollowed.get(id);
          if (
            current &&
            current === receipts.get(id) &&
            previouslyMissing.has(id)
          )
            unfollowed.delete(id);
        },
        complete() {
          for (const [id, receipt] of receipts) {
            if (!seen.has(id) && unfollowed.get(id) === receipt)
              receipt.observedMissing = true;
          }
        },
      };
    },
    hasObservedRemoval(id: string) {
      return unfollowed.get(id)?.observedMissing ?? true;
    },
    isUnfollowing: (id: string) => !!writes.get(id)?.retry,
    isUnfollowed: (id: string) => unfollowed.has(id),
    confirmFollow(id: string) {
      unfollowed.delete(id);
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
    async confirm(id: string, following: boolean) {
      if (lifetime?.aborted) return;
      if (following) unfollowed.delete(id);
      else unfollowed.set(id, { observedMissing: false });
      await Promise.all(
        [...confirmations].map((listener) => listener(id, following)),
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
