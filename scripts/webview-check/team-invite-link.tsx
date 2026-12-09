import { within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { isAndroid, isMobile } from "../../src/build-platform.ts";
import {
  TeamInviteLinkDialog,
  teamInviteCopy,
} from "../../src/channels/TeamInviteLinkDialog.tsx";
import type { EntryLanguage } from "../../src/entry/language.ts";

export async function checkTeamInviteLinkLayouts() {
  await checkTeamInviteLinkLayout();
  if (!isMobile) return;
  const html = document.documentElement;
  const fontSize = html.style.fontSize;
  html.style.fontSize = "200%";
  try {
    await checkTeamInviteLinkLayout("en");
    await checkTeamInviteLinkLayout("ru");
  } finally {
    html.style.fontSize = fontSize;
  }
}

export async function checkTeamInviteLinkLayout(
  language: EntryLanguage = "en",
) {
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
    const controls = [title, copy];
    const before = controls.map((control) => control.getBoundingClientRect());
    const expectStableControls = () => {
      controls.forEach((control, index) => {
        const { x, y } = control.getBoundingClientRect();
        if (
          Math.abs(x - before[index].x) > 1 ||
          Math.abs(y - before[index].y) > 1
        )
          throw Error(`The invite dialog moved ${control.textContent}`);
      });
    };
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
    if (
      details.scrollHeight <= details.clientHeight ||
      getComputedStyle(address).userSelect !== "text"
    )
      throw Error("The long invite link must scroll and remain selectable");
    expectStableControls();
  } finally {
    root.unmount();
    opener.remove();
    host.remove();
  }
}
