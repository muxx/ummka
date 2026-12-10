import type { RefObject } from "react";
import { useFocusOnRemoval } from "../controls/use-focus-on-removal.ts";
import type { EntryLanguage } from "../entry/language.ts";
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
