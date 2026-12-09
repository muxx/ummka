import { within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { isAndroid, isMobile } from "../../src/build-platform.ts";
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
    const copy = screen.getByRole("button", {
      name: isMobile && !isAndroid ? text.copy : text.copyLink,
    });
    const toolbar = isMobile && !isAndroid;
    const controls = [title, copy];
    const before = controls.map((control) => control.getBoundingClientRect());
    const expectStableControls = () => {
      const { top, bottom } = title.getBoundingClientRect();
      if (top < 0 || bottom > document.documentElement.clientHeight)
        throw Error("The invite heading is outside the viewport");
      controls.forEach((control, index) => {
        const { x, y } = control.getBoundingClientRect();
        if (
          Math.abs(x - before[index].x) > 1 ||
          Math.abs(y - before[index].y) > 1
        )
          throw Error(`The invite dialog moved ${control.textContent}`);
      });
      if (toolbar)
        checkToolbarText(title, [
          screen.getByRole("button", { name: text.cancel }),
          copy,
        ]);
    };
    expectStableControls();
    failRead(new TypeError("Offline fixture"));
    const retry = await screen.findByRole("button", { name: text.retry });
    if (retry !== copy) throw Error("Retry did not keep the primary action");
    expectStableControls();
    if (isMobile) {
      const { left, top, bottom, width, height } =
        retry.getBoundingClientRect();
      const visible = [top + 2, bottom - 2].every((y) =>
        retry.contains(document.elementFromPoint(left + width / 2, y)),
      );
      if (width < 44 || height < 44 || !visible)
        throw Error(
          `Invite retry target is clipped or below 44 × 44 CSS pixels`,
        );
    }
    retry.click();
    const address = await screen.findByText(url);
    const details = screen.getByRole("region", { name: text.link });
    // WKWebView exposes this computed value through the prefixed property.
    if (
      details.scrollHeight <= details.clientHeight ||
      getComputedStyle(address).getPropertyValue("-webkit-user-select") !==
        "text"
    )
      throw Error("The long invite link must scroll and remain selectable");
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
    expectStableControls();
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
      copy.click();
      const feedback = screen.getByRole("status");
      await within(feedback).findByText(text.copyFailed);
      if (writes.length !== 1 || writes[0] !== url)
        throw Error(
          "The clipboard rejection did not receive the current invite URL",
        );
      const range = document.createRange();
      range.selectNodeContents(feedback);
      const lines = [...range.getClientRects()];
      const sheet = screen.getByRole("dialog").getBoundingClientRect();
      if (
        !lines.length ||
        lines.some(
          (line) =>
            line.top < sheet.top ||
            line.bottom > sheet.bottom ||
            !feedback.contains(
              document.elementFromPoint(
                line.left + line.width / 2,
                line.top + line.height / 2,
              ),
            ),
        )
      )
        throw Error("The invite copy feedback is clipped by the sheet");
      expectStableControls();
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

function checkToolbarText(title: HTMLElement, buttons: HTMLElement[]) {
  const bounds = title.getBoundingClientRect();
  const actions = buttons.map((button) => button.getBoundingClientRect());
  if (actions[0].right > actions[1].left)
    throw Error("The iPhone invite actions overlap");
  const range = document.createRange();
  for (const part of title.querySelectorAll("span, small")) {
    range.selectNodeContents(part);
    const lines = [...range.getClientRects()];
    if (
      !lines.length ||
      lines.some(
        (line) =>
          line.width === 0 ||
          line.left < bounds.left - 1 ||
          line.right > bounds.right + 1 ||
          actions.some(
            (action) =>
              line.left < action.right &&
              line.right > action.left &&
              line.top < action.bottom &&
              line.bottom > action.top,
          ),
      )
    )
      throw Error(`The iPhone invite heading is clipped or overlaps an action`);
  }
  for (const action of buttons) {
    const label = action.querySelector('[aria-hidden="false"]') ?? action;
    range.selectNodeContents(label);
    const button = action.getBoundingClientRect();
    const text = range.getBoundingClientRect();
    const target = [button.left + 2, button.right - 2].every((x) =>
      action.contains(
        document.elementFromPoint(x, button.top + button.height / 2),
      ),
    );
    if (
      button.width < 44 ||
      button.height < 44 ||
      !target ||
      text.width === 0 ||
      text.left < button.left ||
      text.right > button.right ||
      text.top < button.top ||
      text.bottom > button.bottom
    )
      throw Error("The iPhone invite action label or target is clipped");
  }
}
