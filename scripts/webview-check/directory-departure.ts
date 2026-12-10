import { invoke } from "@tauri-apps/api/core";
import type { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

import { sidebarReadsFor } from "../../src/mattermost/sidebar-read-queue.ts";

export const formerDirectoryChannel = "z".repeat(26);

export async function seedDirectoryDeparture(
  account: Awaited<ReturnType<typeof openAccountRestConnection>>,
) {
  const teamId = "Team0123456789012345678901",
    channelId = formerDirectoryChannel;
  // Seed the earlier membership in the directory scenario, after its real team
  // sidebar is available. Preserve the other rooms in the signed snapshot.
  await sidebarReadsFor(account.lifetime, teamId).action(
    account.lifetime,
    async () => {
      const rid = account.rid;
      const sidebar = await account.readTeamSidebar(teamId);
      if (!sidebar)
        throw Error("The directory fixture needs its signed sidebar");
      const load = await invoke<number>("begin_sidebar_load", { rid, teamId });
      const room = {
        id: channelId,
        kind: "O",
        name: "release-announcements",
        displayName: "Release announcements",
        header: "",
        purpose: "",
        deleteAt: 0,
        muted: false,
      };
      if (
        !(await invoke<boolean>("store_team_sidebar", {
          rid,
          load,
          data: {
            categories: sidebar.data.categories,
            channels: [
              ...sidebar.data.channels.filter(({ id }) => id !== channelId),
              room,
            ],
          },
        }))
      )
        throw Error(
          "The directory fixture could not publish its earlier membership",
        );
      const receipt = await invoke<number | null>(
        "begin_channel_membership_change",
        { rid, teamId, channelId, change: "leave" },
      );
      if (receipt === null)
        throw Error(
          "The directory fixture did not recognize its earlier membership",
        );
      try {
        if (
          !(await invoke<boolean>("apply_channel_membership_change", {
            rid,
            receipt,
          }))
        )
          throw Error("The directory fixture did not depart");
      } finally {
        await invoke("release_channel_membership_change", { rid, receipt });
      }
    },
  );
}
