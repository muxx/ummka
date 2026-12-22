type Observation = { following?: boolean };

type Operation = (
  check: boolean,
  observation: () => Observation,
) => Promise<"check" | undefined>;
type Confirmation = (
  id: string,
  following: boolean,
) => Promise<void> | undefined;

function openSubscriptionWrites(lifetime: AbortSignal) {
  const writes = new Map<
    string,
    { pending: boolean; observation: Observation; retry?: Operation }
  >();
  const unfollowed = new Set<string>();
  const listeners = new Set<() => void>();
  const confirmations = new Set<Confirmation>();
  const publish = () => {
    for (const listener of listeners) listener();
  };
  async function run(id: string, operation: Operation, retainRetry = false) {
    const previous = writes.get(id);
    if (
      lifetime.aborted ||
      previous?.pending ||
      (previous?.retry && !retainRetry)
    )
      return;
    const state = {
      pending: true,
      observation: previous?.observation ?? {},
      retry: retainRetry ? operation : undefined,
    };
    writes.set(id, state);
    publish();
    let result: "check" | undefined;
    try {
      result = await operation(!!previous, () => state.observation);
    } finally {
      if (result === "check" && !lifetime.aborted) state.pending = false;
      else writes.delete(id);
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
      if (lifetime.aborted) return;
      if (following) unfollowed.delete(id);
      else unfollowed.add(id);
      await Promise.all(
        [...confirmations].map((listener) => listener(id, following)),
      );
    },
  };
}

const accounts = new WeakMap<
  AbortSignal,
  ReturnType<typeof openSubscriptionWrites>
>();

export function threadSubscriptionWrites(lifetime: AbortSignal) {
  let writes = accounts.get(lifetime);
  if (!writes) {
    writes = openSubscriptionWrites(lifetime);
    accounts.set(lifetime, writes);
  }
  return writes;
}
