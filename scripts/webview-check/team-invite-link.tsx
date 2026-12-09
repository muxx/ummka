import { within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { isMobile } from "../../src/build-platform.ts";
import { TeamInviteLinkDialog } from "../../src/channels/TeamInviteLinkDialog.tsx";

export async function checkTeamInviteLinkLayout() {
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
          language="en"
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
    const title = screen.getByRole("heading", { level: 2 });
    const copy = screen.getByRole("button", { name: /^Copy/ });
    const controls = [title, copy];
    const before = controls.map((control) => control.getBoundingClientRect());
    failRead(new TypeError("Offline fixture"));
    const retry = await screen.findByRole("button", { name: "Retry" });
    if (isMobile) {
      const { width, height } = retry.getBoundingClientRect();
      if (width < 44 || height < 44)
        throw Error(`Invite retry target is ${width} × ${height} CSS pixels`);
    }
    retry.click();
    const address = await screen.findByText(url);
    const details = screen.getByRole("region", { name: "Invite link" });
    if (
      details.scrollHeight <= details.clientHeight ||
      getComputedStyle(address).userSelect !== "text"
    )
      throw Error("The long invite link must scroll and remain selectable");
    controls.forEach((control, index) => {
      const { x, y } = control.getBoundingClientRect();
      if (
        Math.abs(x - before[index].x) > 1 ||
        Math.abs(y - before[index].y) > 1
      )
        throw Error(`The invite dialog moved ${control.textContent}`);
    });
  } finally {
    root.unmount();
    opener.remove();
    host.remove();
  }
}
