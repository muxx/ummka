import { createContext, type ReactNode, useContext } from "react";
import { flushSync } from "react-dom";
import {
  PublishedInlineLink,
  PublishedLinkNavigation,
  PublishedPostLink,
} from "./PublishedPostLink.tsx";

export const HashtagSearch = createContext<{
  minimumLength: number | undefined;
  open: (tag: string) => void;
} | null>(null);

export function PublishedHashtag({
  tag,
  text = tag,
  mail,
  renderText = (value) => value,
}: {
  tag: string;
  text?: string;
  mail?: string;
  renderText?: (value: string) => ReactNode;
}) {
  const links = useContext(PublishedLinkNavigation);
  const search = useContext(HashtagSearch);
  if (
    !links ||
    search?.minimumLength === undefined ||
    tag.length - 1 < search.minimumLength
  ) {
    if (!mail) return renderText(text);
    return (
      <>
        {renderText(tag.slice(0, -mail.length))}
        <PublishedPostLink
          target={{ kind: "mail", href: `mailto:${mail}` }}
          label={mail}
        >
          {renderText(mail)}
        </PublishedPostLink>
      </>
    );
  }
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
      {renderText(text)}
    </PublishedInlineLink>
  );
}
