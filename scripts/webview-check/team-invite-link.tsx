import { within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { isAndroid, isMobile } from "../../src/build-platform.ts";
import {
  InvitationLinkBlock,
  InvitationLinkLoading,
} from "../../src/channels/InvitationLinkBlock.tsx";
import "../../src/channels/team-invite-people-dialog.css";
import {
  TeamInviteLinkDialog,
  teamInviteCopy,
} from "../../src/channels/TeamInviteLinkDialog.tsx";
import { readClipboardAllowed } from "../../src/device/clipboard-policy.ts";
import type { EntryLanguage } from "../../src/entry/language.ts";

export async function checkTeamInviteLinkLayouts() {
  if (!(await readClipboardAllowed()))
    throw Error(
      "The invite clipboard fixture needs permission to attempt a write",
    );
  checkInviteFieldPosition();
  await checkTeamInviteLinkLayout();
  if (!isMobile) return;
  const html = document.documentElement;
  const fontSize = html.style.fontSize;
  const inset = "--android-navigation-bottom";
  const previousInset = html.style.getPropertyValue(inset);
  html.style.fontSize = "200%";
  if (isAndroid) html.style.setProperty(inset, "48px");
  try {
    await checkTeamInviteLinkLayout("en");
    await checkTeamInviteLinkLayout("ru");
  } finally {
    html.style.fontSize = fontSize;
    if (previousInset) html.style.setProperty(inset, previousInset);
    else html.style.removeProperty(inset);
  }
}

async function checkTeamInviteLinkLayout(language: EntryLanguage = "en") {
  const host = document.createElement("div");
  const opener = document.createElement("button");
  opener.type = "button";
  document.body.append(opener, host);
  const root = createRoot(host);
  const screen = within(host);
  const url = `https://chat.example.test/${"department".repeat(80)}/signup_user_complete/?id=${"a".repeat(26)}`;
  let failRead!: (reason: Error) => void;
  const pending = new Promise<string>((_, reject) => {
    failRead = reject;
  });
  let reads = 0;
  const account = {
    async readTeamInviteLink() {
      return reads++ === 0 ? pending : url;
    },
  };

  try {
    flushSync(() =>
      root.render(
        <TeamInviteLinkDialog
          account={account}
          teamId={"t".repeat(26)}
          name="North"
          language={language}
          allowed
          online
          opener={opener}
          close={() => root.unmount()}
          sessionIssue={() => {
            throw Error("Unexpected invite link session issue");
          }}
        />,
      ),
    );
    const text = teamInviteCopy[language];
    const title = screen.getByRole("heading", { level: 2 });
    const dialog = screen.getByRole("dialog");
    const expectInside = (control: HTMLElement) => {
      const target = control.getBoundingClientRect();
      const sheet = dialog.getBoundingClientRect();
      if (target.top < sheet.top || target.bottom > sheet.bottom)
        throw Error("An invite control is clipped by the dialog");
      if (isMobile && (target.width < 44 || target.height < 44))
        throw Error("An invite control has a touch target below 44 × 44");
    };
    if (document.activeElement !== title)
      throw Error("The invite heading did not receive focus while loading");
    failRead(new TypeError("Offline fixture"));
    const retry = await screen.findByRole("button", { name: text.retry });
    expectInside(retry);
    retry.click();
    const address = await screen.findByText(url);
    const copy = screen.getByRole("button", {
      name: language === "ru" ? "Скопировать ссылку" : "Copy link",
    });
    expectInside(copy);
    const details = address.closest<HTMLElement>(".team-invite-link-details");
    if (
      !details ||
      getComputedStyle(address).getPropertyValue("-webkit-user-select") !==
        "text"
    )
      throw Error("The invite link must remain selectable");
    const previousHeight = details.style.maxHeight;
    details.style.maxHeight = "160px";
    const textRange = document.createRange();
    textRange.selectNodeContents(address);
    const bounds = details.getBoundingClientRect();
    const visibleLine = [...textRange.getClientRects()].some(
      (line) =>
        line.top >= bounds.top &&
        line.bottom <= bounds.bottom &&
        address.contains(
          document.elementFromPoint(
            line.left + line.width / 2,
            line.top + line.height / 2,
          ),
        ),
    );
    details.scrollTop = 16;
    if (!visibleLine || details.scrollTop === 0)
      throw Error(
        "The invite URL does not expose a selectable, scrollable line",
      );
    details.scrollTop = 0;
    details.style.maxHeight = previousHeight;
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writes: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        async writeText(value: string) {
          writes.push(value);
          throw Error("Fixture clipboard denied");
        },
      },
    });
    try {
      const block = address.closest(".invitation-link-block");
      if (!block) throw Error("Missing invite code block");
      const offset = () => {
        // Geometry reads update layout without waiting for a hidden window to paint.
        const bounds = block.getBoundingClientRect();
        const button = copy.getBoundingClientRect();
        return { x: bounds.right - button.right, y: button.top - bounds.top };
      };
      const before = offset();
      copy.click();
      await within(screen.getByRole("status")).findByText(
        language === "ru"
          ? "Не удалось скопировать ссылку."
          : "Couldn’t copy the link.",
      );
      if (writes.length !== 1 || writes[0] !== url)
        throw Error(
          "The clipboard rejection did not receive the current invite URL",
        );
      const feedback = host.querySelector<HTMLElement>(
        ".post-code-copy-feedback",
      );
      if (!feedback)
        throw Error("The clipboard rejection has no visible feedback");
      const feedbackBounds = feedback.getBoundingClientRect();
      const overlapsAddress = [...textRange.getClientRects()].some(
        (line) =>
          line.left < feedbackBounds.right &&
          line.right > feedbackBounds.left &&
          line.top < feedbackBounds.bottom &&
          line.bottom > feedbackBounds.top,
      );
      if (overlapsAddress)
        throw Error("The invite copy feedback overlaps the URL");
      const visible = feedback.contains(
        document.elementFromPoint(
          feedbackBounds.left + feedbackBounds.width / 2,
          feedbackBounds.top + feedbackBounds.height / 2,
        ),
      );
      if (!visible)
        throw Error("The invite copy feedback is clipped by the sheet");
      const after = offset();
      if (Math.abs(before.x - after.x) > 1 || Math.abs(before.y - after.y) > 1)
        throw Error("The invite copy control moved after feedback");
    } finally {
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  } finally {
    root.unmount();
    opener.remove();
    host.remove();
  }
}

// Numbers beside hyphens can wrap differently from letters in Chromium.
function checkInviteFieldPosition() {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;top:0;left:0;visibility:hidden";
  if (isAndroid) host.dataset.platform = "android";
  document.body.append(host);
  const root = createRoot(host);
  const serverUrl = "https://chat-12.example.test/123456-7890";
  const url = `${serverUrl}/signup_user_complete/?id=${"a".repeat(26)}`;
  function positions(ready: boolean) {
    flushSync(() =>
      root.render(
        <>
          <div className="invite-people-dialog__link">
            <strong>Invite link</strong>
            {ready ? (
              <InvitationLinkBlock
                url={url}
                language="en"
                focusOnRemoval={{ current: null }}
              />
            ) : (
              <InvitationLinkLoading serverUrl={serverUrl} message="Reading" />
            )}
          </div>
          <input type="search" />
        </>,
      ),
    );
    const field = host.querySelector("input");
    if (!field) throw Error("Missing invite search field");
    return [370, 376, 378, 380, 420].map((width) => {
      host.style.width = `${width}px`;
      return field.getBoundingClientRect().top;
    });
  }
  try {
    const pending = positions(false);
    const ready = positions(true);
    if (ready.some((top, index) => Math.abs(top - pending[index]) > 1))
      throw Error(`The invite link moved search: ${pending} to ${ready}`);
  } finally {
    root.unmount();
    host.remove();
  }
}
