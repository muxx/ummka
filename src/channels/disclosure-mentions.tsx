import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useState,
} from "react";

import type { MentionProfiles } from "./PublishedMention.tsx";

export const DisclosureMentionVisibility = createContext<
  ((token: string) => boolean) | null
>(null);

export function useDisclosureMentions() {
  const parent = useContext(DisclosureMentionVisibility);
  const [visible, setVisible] = useState<ReadonlySet<string> | null>(
    () => new Set(),
  );
  const permits = useCallback(
    (token: string) =>
      (!visible || visible.has(token)) && (!parent || parent(token)),
    [parent, visible],
  );
  const measure = useCallback(
    (body: HTMLElement, clip?: number | DOMRectReadOnly) => {
      if (clip === undefined) {
        setVisible(null);
        return false;
      }
      const tokens = new Set<string>();
      for (const token of body.querySelectorAll<HTMLElement>(
        "[data-mention-origin]",
      )) {
        const id = token.dataset.mentionOrigin;
        const hidden = token.closest("[inert]");
        if (!id || (hidden && body.contains(hidden))) continue;
        const origin = token.getBoundingClientRect();
        if (
          typeof clip === "number"
            ? origin.top < clip
            : origin.top >= clip.top &&
              origin.top < clip.bottom &&
              origin.left >= clip.left &&
              origin.left < clip.right
        )
          tokens.add(id);
      }
      const focusedMention = body.ownerDocument.activeElement
        ?.closest("[data-disclosure-mention]")
        ?.querySelector<HTMLElement>(":scope > [data-mention-origin]");
      const focusClipped =
        !!focusedMention &&
        body.contains(focusedMention) &&
        !tokens.has(focusedMention.dataset.mentionOrigin ?? "");
      setVisible((prior) =>
        prior &&
        prior.size === tokens.size &&
        [...tokens].every((id) => prior.has(id))
          ? prior
          : tokens,
      );
      return focusClipped;
    },
    [],
  );
  return { permits, measure };
}

export function DisclosureMention({
  handle,
  literal,
  children,
  marker,
  register,
  channel,
}: {
  handle: string;
  register?: MentionProfiles["register"];
  channel?: string;
  literal: string;
  children: ReactNode;
  marker?: RefObject<HTMLSpanElement | null>;
}) {
  const permits = useContext(DisclosureMentionVisibility);
  const occurrence = useId();
  const visible = !permits || permits(occurrence);
  useLayoutEffect(
    () => (visible ? register?.(handle, channel) : undefined),
    [visible, register, handle, channel],
  );
  if (!permits) return children;
  return (
    <span
      ref={marker}
      data-disclosure-mention={handle}
      data-mention-clipped={visible ? undefined : ""}
    >
      {/* Measure the text insertion point. A resolved label can wrap onto
          another line without changing the lookup that supplied it. */}
      <span data-mention-origin={occurrence} aria-hidden="true" />
      <wbr />
      {visible ? children : literal}
    </span>
  );
}
