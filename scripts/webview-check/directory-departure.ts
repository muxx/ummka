import { invoke } from "@tauri-apps/api/core";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

export const formerDirectoryChannel = "z".repeat(26);

export async function seedDirectoryDeparture(server: string) {
  // Seed the user's earlier visit at the team picker, before a mounted channel
  // can refresh its signed sidebar as a consequence of being read.
  const account = await openAccountRestConnection(server, "f".repeat(26));
  try {
    const teamId = "Team0123456789012345678901",
      channelId = formerDirectoryChannel;
    const rid = account.rid;
    const sidebar = await account.readTeamSidebar(teamId);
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
          categories: sidebar?.data.categories ?? [],
          channels: [
            ...(sidebar?.data.channels ?? []).filter(
              ({ id }) => id !== channelId,
            ),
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
  } finally {
    await account.close();
  }
}
