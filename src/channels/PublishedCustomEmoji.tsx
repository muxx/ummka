import { createContext, useEffect, useMemo, useRef, useState } from "react";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

type EmojiAccount = Pick<
  WorkspaceConnection,
  "lifetime" | "readCustomEmojiImage" | "readPublishedCustomEmojiId"
>;

export const PublishedEmojiAccount = createContext<EmojiAccount | null>(null);

export function PublishedCustomEmoji({
  account,
  name,
  literal,
}: {
  account: EmojiAccount;
  name: string;
  literal: string;
}) {
  const element = useRef<HTMLSpanElement>(null);
  const request = useMemo(() => ({ account, name }), [account, name]);
  const [shown, setShown] = useState<{
    request: typeof request;
    url: string;
  }>();
  useEffect(() => {
    const { account, name } = request;
    const target = element.current;
    if (!target || account.lifetime.aborted) return;
    const owner = new AbortController();
    const signal = AbortSignal.any([owner.signal, account.lifetime]);
    let url: string | undefined;
    const release = () => {
      if (url) URL.revokeObjectURL(url);
      url = undefined;
    };
    async function load() {
      const id = await account.readPublishedCustomEmojiId(name, signal);
      if (!id || signal.aborted) return;
      const result = await account.readCustomEmojiImage(id, signal);
      if (signal.aborted || result.kind !== "found") return;
      url = URL.createObjectURL(result.image);
      const image = new Image();
      image.src = url;
      await image.decode();
      if (!signal.aborted && url) setShown({ request, url });
    }
    const observer = new IntersectionObserver((entries) => {
      if (signal.aborted || !entries.some((entry) => entry.isIntersecting))
        return;
      observer.disconnect();
      void load().catch(release);
    });
    function retire() {
      observer.disconnect();
      release();
      setShown(undefined);
    }
    observer.observe(target);
    account.lifetime.addEventListener("abort", retire, { once: true });
    return () => {
      account.lifetime.removeEventListener("abort", retire);
      observer.disconnect();
      owner.abort();
      release();
    };
  }, [request]);

  return (
    <span ref={element}>
      {shown?.request === request && !account.lifetime.aborted ? (
        <img className="published-inline-emoji" alt={literal} src={shown.url} />
      ) : (
        literal
      )}
    </span>
  );
}
