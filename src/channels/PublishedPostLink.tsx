import {
  createContext,
  type MouseEvent,
  type ReactNode,
  useContext,
} from "react";
import {
  publishedLinkHref,
  type publishedLinkTarget,
} from "./published-link-target.ts";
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
  className,
  description,
  prepareOrigin,
}: {
  target: ReturnType<typeof publishedLinkTarget>;
  label: string;
  children: ReactNode;
  className?: string;
  description?: string;
  prepareOrigin?: () => HTMLAnchorElement | null;
}) {
  const navigation = useContext(PublishedLinkNavigation);
  const href = publishedLinkHref(target, navigation?.serverUrl);
  if (!href || !navigation) return children;
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const origin = prepareOrigin ? prepareOrigin() : event.currentTarget;
    if (origin) navigation.open(href, origin);
  };
  return (
    <a
      href={href}
      className={className}
      aria-description={description}
      data-tooltip={description}
      data-published-link=""
      data-published-link-label={label}
      onClick={open}
      onAuxClick={(event) => {
        if (event.button === 1) open(event);
      }}
    >
      {children}
    </a>
  );
}
