import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type {
  ImageAddress,
  ImageSources,
  ImageTarget,
} from "../mattermost/account-image-sources.ts";

const unobserved = { revision: 0, denied: false, recovery: 0 };
const noSubscription = {
  subscribe: () => () => {},
  getSnapshot: () => unobserved,
};

export function useImageAddress(
  sources: ImageSources | undefined,
  source: ImageTarget | undefined,
  lifetime: AbortSignal | undefined,
  requested = false,
  revision?: number,
) {
  const file =
    source?.kind === "attachment" ? source.request.fileId : undefined;
  const store = useMemo(
    () => (file && sources?.fileAccess?.(file)) || noSubscription,
    [sources, file],
  );
  const access = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const ready = Boolean(access);
  const recovery = access?.recovery ?? 0;
  // A new view starts at the latest observed change. Only a change received
  // while this view is mounted should switch an online request to cache.
  const opening = useMemo(
    () => ({ source, recovery: store.getSnapshot()?.recovery ?? 0 }),
    [source, store],
  );
  const recovered = recovery > opening.recovery;
  const target = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState<{
    target: ImageTarget;
    address: ImageAddress;
    signal: AbortSignal;
    recovery: number;
    revision: number;
  }>();
  const [unavailable, setUnavailable] = useState<ImageTarget>();
  const previousRevision = useRef(revision);
  useLayoutEffect(() => {
    const revisionChanged =
      previousRevision.current !== revision || recovery > 0;
    previousRevision.current = revision;
    const cell = target.current;
    if (!ready || !source || !sources || !lifetime || lifetime.aborted || !cell)
      return;
    const decision = store.getSnapshot();
    const superseded = () => {
      const current = store.getSnapshot();
      return current?.denied && current.revision !== decision?.revision;
    };
    const request =
      source.kind === "team" && revision !== undefined
        ? { ...source, revision }
        : source.kind === "attachment"
          ? {
              ...source,
              request: recovered
                ? { ...source.request, access: "cache" as const }
                : source.request,
              revision: decision?.revision || undefined,
            }
          : source;
    const owner = new AbortController();
    const retire = () => {
      owner.abort();
      setShown(undefined);
    };
    const load = () => {
      const pending = sources.acquire(request, owner.signal);
      // A render-time peek can belong to a row that releases its URL during
      // this commit. Acquire our own reader before exposing even a warm URL.
      const warm = sources.peek(request);
      const show = (address: ImageAddress) => {
        if (owner.signal.aborted) return;
        setUnavailable(undefined);
        setShown({
          target: source,
          address,
          signal: owner.signal,
          recovery,
          revision: decision?.revision ?? 0,
        });
      };
      if (warm) show(warm);
      void pending.then(
        (address) => {
          if (address !== warm) show(address);
        },
        () => {
          if (!owner.signal.aborted && !superseded()) {
            setUnavailable(source);
          }
        },
      );
    };
    let observer: IntersectionObserver | undefined;
    if (
      requested ||
      revisionChanged ||
      (source.kind !== "emoji" && sources.peek(request))
    )
      load();
    else {
      observer = new IntersectionObserver((entries) => {
        if (
          !entries.some(
            (entry) => entry.isIntersecting ?? entry.intersectionRatio > 0,
          ) ||
          owner.signal.aborted
        )
          return;
        observer?.disconnect();
        load();
      });
      observer.observe(cell);
    }
    lifetime.addEventListener("abort", retire, { once: true });
    return () => {
      observer?.disconnect();
      owner.abort();
      lifetime.removeEventListener("abort", retire);
    };
  }, [
    sources,
    source,
    lifetime,
    requested,
    revision,
    store,
    ready,
    recovered,
    recovery,
  ]);
  const address =
    access &&
    shown &&
    shown.target === source &&
    shown.recovery === recovery &&
    !shown.signal.aborted &&
    !lifetime?.aborted
      ? shown.address
      : undefined;
  return {
    target,
    address: access?.denied ? undefined : address,
    pendingAddress: address,
    superseded: Boolean(access?.denied && access.revision !== shown?.revision),
    access,
    unavailable: Boolean(
      source &&
        (access === null || unavailable === source) &&
        !lifetime?.aborted,
    ),
    signal: shown?.target === source ? shown?.signal : undefined,
  };
}
