import {
  createContext,
  type ReactNode,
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
  const measure = useCallback((body: HTMLElement, cutoff?: number) => {
    if (cutoff === undefined) {
      setVisible(null);
      return;
    }
    const names = new Set<string>();
    for (const token of body.querySelectorAll<HTMLElement>(
      "[data-disclosure-mention]",
    )) {
      const name = token.dataset.disclosureMention;
      const hidden = token.closest("[inert]");
      if (
        name &&
        !(hidden && body.contains(hidden)) &&
        token.getBoundingClientRect().top < cutoff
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
  }, []);
  return { permits, measure };
}

export function DisclosureMention({
  handle,
  literal,
  children,
}: {
  handle: string;
  literal: string;
  children: ReactNode;
}) {
  const permits = useContext(DisclosureMentionVisibility);
  if (!permits) return children;
  return (
    <span data-disclosure-mention={handle}>
      {permits(handle) ? children : literal}
    </span>
  );
}
