import { useLayoutEffect, useRef, useState } from "react";
import type {
  ImageAddress,
  ImageSources,
  ImageTarget,
} from "../mattermost/account-image-sources.ts";

// A signed refusal also withdraws already painted copies in the same account.
const withdrawals = new WeakMap<ImageSources, EventTarget>();

export function useImageAddress(
  sources: ImageSources | undefined,
  source: ImageTarget | undefined,
  lifetime: AbortSignal | undefined,
  requested = false,
  revision?: number,
) {
  const target = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState<{
    target: ImageTarget;
    address: ImageAddress;
    signal: AbortSignal;
  }>();
  const [unavailable, setUnavailable] = useState<ImageTarget>();
  const [withdrawn, setWithdrawn] = useState<ImageTarget>();
  const previousRevision = useRef(revision);
  useLayoutEffect(() => {
    const revisionChanged = previousRevision.current !== revision;
    previousRevision.current = revision;
    const cell = target.current;
    if (!source || !sources || !lifetime || lifetime.aborted || !cell) return;
    const request =
      source.kind === "team" && revision !== undefined
        ? { ...source, revision }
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
        if (!owner.signal.aborted)
          setShown({ target: source, address, signal: owner.signal });
      };
      if (warm) show(warm);
      void pending.then(
        (address) => {
          if (address !== warm) show(address);
        },
        () => {
          if (!owner.signal.aborted) setUnavailable(source);
        },
      );
    };
    let events: EventTarget | undefined;
    const withdraw = () => {
      retire();
      setWithdrawn(source);
    };
    if (source.kind === "attachment") {
      events = withdrawals.get(sources) ?? new EventTarget();
      withdrawals.set(sources, events);
      events.addEventListener(source.request.fileId, withdraw);
    }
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
      if (source.kind === "attachment")
        events?.removeEventListener(source.request.fileId, withdraw);
      lifetime.removeEventListener("abort", retire);
    };
  }, [sources, source, lifetime, requested, revision]);
  const address =
    shown &&
    shown.target === source &&
    !shown.signal.aborted &&
    !lifetime?.aborted
      ? shown.address
      : undefined;
  return {
    target,
    address,
    withdrawn: Boolean(source && withdrawn === source),
    async imageFailed() {
      if (
        !sources ||
        source?.kind !== "attachment" ||
        source.request.access !== "obtain" ||
        !address ||
        !lifetime
      )
        return;
      // Error UI may unmount the image before the native status arrives.
      // Keep the address alive just until that status has been read.
      const reader = new AbortController();
      try {
        const active = AbortSignal.any([reader.signal, lifetime]);
        const held = await sources.acquire(source, active);
        if (held !== address) return;
        const result = await held.result(active);
        if (result?.status === 401 || result?.status === 403)
          withdrawals
            .get(sources)
            ?.dispatchEvent(new Event(source.request.fileId));
      } catch {
        // Closing the account or the view can retire the native address.
      } finally {
        reader.abort();
      }
    },
    unavailable: Boolean(
      source && unavailable === source && !lifetime?.aborted,
    ),
    signal: shown?.target === source ? shown?.signal : undefined,
  };
}
