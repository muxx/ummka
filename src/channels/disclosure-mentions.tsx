import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useState,
} from "react";

export const DisclosureMentionVisibility = createContext<
  ((handle: string) => boolean) | null
>(null);

export function useDisclosureMentions() {
  const parent = useContext(DisclosureMentionVisibility);
  const [visible, setVisible] = useState<ReadonlySet<string> | null>(
    () => new Set(),
  );
  const permits = useCallback(
    (name: string) =>
      (!visible || visible.has(name)) && (!parent || parent(name)),
    [parent, visible],
  );
  const measure = useCallback(
    (body: HTMLElement, clip?: number | DOMRectReadOnly) => {
      if (clip === undefined) {
        setVisible(null);
        return;
      }
      const names = new Set<string>();
      for (const token of body.querySelectorAll<HTMLElement>(
        "[data-mention-origin]",
      )) {
        const name = token.parentElement?.dataset.disclosureMention;
        const hidden = token.closest("[inert]");
        if (!name || (hidden && body.contains(hidden))) continue;
        const origin = token.getBoundingClientRect();
        if (
          typeof clip === "number"
            ? origin.top < clip
            : origin.top >= clip.top &&
              origin.top < clip.bottom &&
              origin.left >= clip.left &&
              origin.left < clip.right
        )
          names.add(name);
      }
      setVisible((prior) =>
        prior &&
        prior.size === names.size &&
        [...names].every((name) => prior.has(name))
          ? prior
          : names,
      );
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
}: {
  handle: string;
  literal: string;
  children: ReactNode;
  marker?: RefObject<HTMLSpanElement | null>;
}) {
  const permits = useContext(DisclosureMentionVisibility);
  if (!permits) return children;
  const visible = permits(handle);
  return (
    <span
      ref={marker}
      data-disclosure-mention={handle}
      data-mention-clipped={visible ? undefined : ""}
    >
      {/* Measure the text insertion point. A resolved label can wrap onto
          another line without changing the lookup that supplied it. */}
      <span data-mention-origin="" aria-hidden="true" />
      <wbr />
      {visible ? children : literal}
    </span>
  );
}
