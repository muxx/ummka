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
) {
  const target = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState<{
    target: ImageTarget;
    address: ImageAddress;
  }>();
  useLayoutEffect(() => {
    const cell = target.current;
    if (!source || !sources || !lifetime || lifetime.aborted || !cell) return;
    const owner = new AbortController();
    const retire = () => {
      owner.abort();
      setShown(undefined);
    };
    const load = () => {
      void sources.acquire(source, owner.signal).then(
        (address) => {
          if (!owner.signal.aborted) setShown({ target: source, address });
        },
        () => {},
      );
    };
    let observer: IntersectionObserver | undefined;
    if (sources.peek(source)) load();
    else {
      observer = new IntersectionObserver((entries) => {
        if (
          !entries.some((entry) => entry.isIntersecting) ||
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
  }, [sources, source, lifetime]);
  const address =
    source && !lifetime?.aborted
      ? (sources?.peek(source) ??
        (shown?.target === source ? shown.address : undefined))
      : undefined;
  return { target, address };
}
