import { createContext, type ReactNode, useContext } from "react";
import { flushSync } from "react-dom";
import {
  PublishedInlineLink,
  PublishedLinkNavigation,
} from "./PublishedPostLink.tsx";

export const HashtagSearch = createContext<{
  minimumLength: number | undefined;
  open: (tag: string) => void;
} | null>(null);

export function PublishedHashtag({
  tag,
  children,
}: {
  tag: string;
  children: ReactNode;
}) {
  const links = useContext(PublishedLinkNavigation);
  const search = useContext(HashtagSearch);
  if (
    !links ||
    search?.minimumLength === undefined ||
    tag.length - 1 < search.minimumLength
  )
    return children;
  function activate(anchor: HTMLAnchorElement) {
    const modal = anchor.closest<HTMLDialogElement>("dialog[open]");
    if (modal) {
      // Let the reading surface release its own modal and honour a veto during a write.
      flushSync(() =>
        modal.dispatchEvent(new Event("cancel", { cancelable: true })),
      );
      if (modal.isConnected && modal.open) return;
    }
    search?.open(tag);
  }
  return (
    <PublishedInlineLink href="#workspace-search-results" onOpen={activate}>
      {children}
    </PublishedInlineLink>
  );
}
