import { useLayoutEffect, useRef, useState } from "react";
import type {
  ImageAddress,
  ImageSources,
  ImageTarget,
} from "../mattermost/account-image-sources.ts";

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
    unavailable: Boolean(
      source && unavailable === source && !lifetime?.aborted,
    ),
    signal: shown?.target === source ? shown?.signal : undefined,
  };
}
