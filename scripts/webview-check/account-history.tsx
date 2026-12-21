import { invoke } from "@tauri-apps/api/core";
import { waitFor } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { targetPlatform } from "../../src/build-platform.ts";
import { AccountTeamWindow } from "../../src/entry/AccountTeamWindow.tsx";
import { createAccountDisplayLanguages } from "../../src/entry/account-display-language.ts";
import { accountEventConnections } from "../../src/mattermost/account-event-connections.ts";
import { matchesAndroidPush } from "../../src/mattermost/android-push.ts";
import {
  forgetInstallation,
  rememberInstallation,
} from "../../src/mattermost/installation-registry.ts";
import {
  openAccountRestConnection,
  openNativeRestConnection,
} from "../../src/mattermost/native-rest.ts";
import { createThreadReadCoordination } from "../../src/mattermost/thread-read-coordination.ts";
import { fixtureStep } from "./fixture-step.ts";

export async function checkAccountHistory(server: string) {
  const account =
    targetPlatform === "android"
      ? null
      : accountEventConnections({
          opened() {},
          closed() {},
          notice() {},
        });
  const user = "f".repeat(26);
  const channelId = "d".repeat(26);
  // Start the same account observer as a remembered login with no open view.
  await rememberInstallation(server);
  const host = document.createElement("div");
  document.body.append(host);
  const window = createRoot(host);
  if (account) account.reconcile([server], null);
  else
    flushSync(() =>
      window.render(
        <AccountTeamWindow
          serverUrl={server}
          userId={user}
          language="en"
          displayLanguages={createAccountDisplayLanguages()}
          threadReads={createThreadReadCoordination()}
          onSessionEnded={() => {
            throw Error("Prepared Android account retired");
          }}
        >
          {() => null}
        </AccountTeamWindow>,
      ),
    );
  const observer = await fixtureStep("background-account-open", () =>
    openAccountRestConnection(server, user),
  );
  try {
    if (targetPlatform === "android") {
      const [snapshot] = await invoke<[string, string[]]>(
        "android_push_cards",
        {
          rid: observer.rid,
          remove: [],
        },
      );
      if (
        !snapshot ||
        !(await matchesAndroidPush(observer.rid, snapshot)) ||
        (await matchesAndroidPush(observer.rid, "different-login"))
      ) {
        throw Error("Android notification tap did not verify its login");
      }
    }
    const address = {
      channelId,
      teamId: "Team0123456789012345678901",
      rootId: "26".padStart(26, "r"),
      collapsedThreads: true,
    };
    await waitFor(
      async () => {
        const oldest = await observer.readThreadWindow({
          ...address,
          position: { kind: "oldestInLatest" },
          limit: 120,
        });
        const latest = await observer.readThreadWindow({
          ...address,
          position: { kind: "latest" },
          limit: 120,
        });
        const channel = await observer.readChannelWindow({
          channelId,
          collapsedThreads: true,
          kind: "latest",
          limit: 1,
        });
        if (
          oldest.kind !== "ready" ||
          latest.kind !== "ready" ||
          oldest.up.kind !== "end" ||
          latest.down.kind !== "end" ||
          channel?.posts[0]?.message !== "Followed discussion 1"
        )
          throw Error(
            "The unvisited thread or joined channel is still missing history",
          );
        const messages = new Set(
          [...oldest.replies, ...latest.replies].map((row) => row.message),
        );
        if (
          messages.size !== 131 ||
          !Array.from({ length: 131 }, (_, i) =>
            messages.has(`Prepared answer ${i + 1}`),
          ).every(Boolean)
        )
          throw Error("A followed discussion is missing replies");
      },
      { timeout: 15000 },
    );
    const control = await openNativeRestConnection(server);
    try {
      const response = await control.fetchApi(
        `${control.basePath}/api/v4/system/ping?prepared=1`,
      );
      if (response.status !== 204)
        throw Error("The server did not verify background reads");
    } finally {
      await control.close();
    }
  } finally {
    flushSync(() => window.unmount());
    host.remove();
    account?.close();
    await observer.close();
    await forgetInstallation(server);
  }
}
