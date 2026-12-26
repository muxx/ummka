import type { RefObject } from "react";
import { useFocusOnRemoval } from "../controls/use-focus-on-removal.ts";
import type { EntryLanguage } from "../entry/language.ts";
import { teamInviteUrl } from "../mattermost/team-invite-link.ts";
import { ListLoading } from "./ListLoading.tsx";
import { CodeCopy } from "./PublishedCodeReader.tsx";
import "./published-post.css";

export function InvitationLinkBlock({
  url,
  language,
  focusOnRemoval,
}: {
  url: string;
  language: EntryLanguage;
  focusOnRemoval: RefObject<HTMLElement | null>;
}) {
  const linkBlock = useFocusOnRemoval(focusOnRemoval);
  return (
    <div
      key={url}
      ref={linkBlock}
      className="post-code-desktop invitation-link-block"
    >
      <section
        // biome-ignore lint/a11y/noNoninteractiveTabindex: The link is selectable with the keyboard.
        tabIndex={0}
        aria-label={language === "ru" ? "Ссылка-приглашение" : "Invite link"}
        onKeyDown={(event) => {
          if (
            event.key.toLowerCase() !== "a" ||
            (!event.ctrlKey && !event.metaKey) ||
            event.altKey ||
            event.shiftKey
          )
            return;
          const selection = event.currentTarget.ownerDocument.getSelection();
          const address = event.currentTarget.querySelector("code");
          if (!selection || !address) return;
          event.preventDefault();
          selection.selectAllChildren(address);
        }}
      >
        <pre dir="ltr">
          <code>{url}</code>
        </pre>
      </section>
      <CodeCopy source={url} locale={language} kind="link" />
    </div>
  );
}

// Match the confirmed address's line breaks without exposing a selectable URL.
// Mattermost invite IDs are 26 ASCII letters or digits. Keep URL punctuation.
export function InvitationLinkLoading({
  serverUrl,
  message,
}: {
  serverUrl: string;
  message: string;
}) {
  const shape = teamInviteUrl(serverUrl, "x".repeat(26))
    .replace(/[a-z]/gi, "x")
    .replace(/[0-9]/g, "0");
  return (
    <div className="invitation-link-loading">
      <div
        className="post-code-desktop invitation-link-block"
        aria-hidden="true"
      >
        <section>
          <pre dir="ltr">
            <code data-measure={shape} />
          </pre>
        </section>
        {/* On older WebViews the control occupies its own row below the URL. */}
        <div className="post-code-copy">
          <span className="post-code-copy-button" />
        </div>
      </div>
      <ListLoading message={message} />
    </div>
  );
}
