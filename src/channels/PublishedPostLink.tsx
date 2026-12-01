import { createContext, type ReactNode, useContext } from "react";
import type { publishedLinkTarget } from "./published-link-target.ts";
import type { PublishedReadingProposal } from "./published-reading-history.ts";

export type BookmarkLinkTarget =
  | { kind: "link"; href: string }
  | { kind: "board"; href: string };

export const PublishedLinkNavigation = createContext<{
  serverUrl: string;
  openBookmark?: (
    target: BookmarkLinkTarget,
    origin: HTMLButtonElement,
  ) => void;
  open: (
    href: string,
    origin: HTMLAnchorElement,
    reading?: PublishedReadingProposal,
  ) => void;
} | null>(null);

export function PublishedPostLink({
  target,
  label,
  children,
}: {
  target: ReturnType<typeof publishedLinkTarget>;
  label: string;
  children: ReactNode;
}) {
  const navigation = useContext(PublishedLinkNavigation);
  if (!target || !navigation) return children;
  const href =
    target.kind === "sitePath"
      ? new URL(target.href, navigation.serverUrl).href
      : target.href;
  return (
    <a
      href={href}
      data-published-link=""
      data-published-link-label={label}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        navigation.open(href, event.currentTarget);
      }}
      onAuxClick={(event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        event.stopPropagation();
        navigation.open(href, event.currentTarget);
      }}
    >
      {children}
    </a>
  );
}
