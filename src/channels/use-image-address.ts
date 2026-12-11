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
  // The initial snapshot belongs to this opening. Only a later recovery can
  // switch its request to the rendition that just became available on disk.
  const opening = useMemo(
    () => ({
      source,
      store,
      recovery: ready ? store.getSnapshot()?.recovery : undefined,
    }),
    [source, store, ready],
  );
  const recovered =
    opening.recovery !== undefined && recovery > opening.recovery;
  const attempt = useMemo(
    () =>
      ready &&
      source?.kind === "attachment" &&
      source.request.access === "obtain"
        ? { opening, recovery }
        : undefined,
    [opening, ready, recovery, source],
  );
  const [finishedAttempt, setFinishedAttempt] = useState<typeof attempt>();
  const target = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState<{
    target: ImageTarget;
    address: ImageAddress;
    signal: AbortSignal;
    recovery: number;
    probing: boolean;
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
    const request =
      source.kind === "team" && revision !== undefined
        ? { ...source, revision }
        : source.kind === "attachment"
          ? {
              ...source,
              request: recovered
                ? { ...source.request, access: "cache" as const }
                : source.request,
              revision: store.getSnapshot()?.revision || undefined,
            }
          : source;
    const owner = new AbortController();
    const retire = () => {
      owner.abort();
      setShown(undefined);
    };
    let probe: HTMLImageElement | undefined;
    const load = () => {
      const pending = sources.acquire(request, owner.signal);
      // A render-time peek can belong to a row that releases its URL during
      // this commit. Acquire our own reader before exposing even a warm URL.
      const warm = sources.peek(request);
      const show = (address: ImageAddress) => {
        if (owner.signal.aborted) return;
        // A newly opened online view can request fresh bytes while the old picture stays hidden.
        const probing = Boolean(attempt && store.getSnapshot()?.denied);
        if (probing) {
          probe = new Image();
          probe.onerror = () => {
            if (!owner.signal.aborted) setFinishedAttempt(attempt);
          };
          probe.src = address.url;
        }
        setUnavailable(undefined);
        setShown({
          target: source,
          address,
          signal: owner.signal,
          recovery,
          probing,
        });
      };
      if (warm) show(warm);
      void pending.then(
        (address) => {
          if (address !== warm) show(address);
        },
        () => {
          if (!owner.signal.aborted) {
            setUnavailable(source);
            setFinishedAttempt(attempt);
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
      if (probe) {
        probe.onload = probe.onerror = null;
        probe.removeAttribute("src");
      }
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
    attempt,
  ]);
  const address =
    access &&
    !access.denied &&
    shown &&
    shown.target === source &&
    shown.recovery === recovery &&
    !shown.signal.aborted &&
    !lifetime?.aborted
      ? shown.address
      : undefined;
  return {
    target,
    address,
    access,
    checkingAccess: Boolean(
      attempt &&
        finishedAttempt !== attempt &&
        (!shown ||
          shown.target !== source ||
          shown.recovery !== recovery ||
          shown.probing),
    ),
    unavailable: Boolean(
      source &&
        (access === null || unavailable === source) &&
        !lifetime?.aborted,
    ),
    signal: shown?.target === source ? shown?.signal : undefined,
  };
}
