import { invoke } from "@tauri-apps/api/core";
import {
  getCurrentAccountId,
  openAccountRestConnection,
} from "../../src/mattermost/native-rest.ts";

const teamId = "Team0123456789012345678901";
const channelId = "c".repeat(26);
const otherTeam = "q".repeat(26);
const otherChannel = "r".repeat(26);
const list = { kind: "list" } as const;

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;
type Teams = NonNullable<
  Awaited<ReturnType<Account["readJoinedTeams"]>>
>["teams"];

async function storeTeams(account: Account, teams: Teams) {
  const { rid } = account;
  const { preferences } = await account.readWorkspaceSettings();
  if (!preferences) throw Error("Missing saved preferences for selection test");
  const load = await invoke<number>("begin_team_directory_load", { rid });
  if (
    !(await invoke<boolean>("store_team_directory", {
      rid,
      load,
      teams,
      preferences,
    }))
  )
    throw Error("Selection fixture could not publish its joined teams");
}

async function withSavedAccount(
  root: string,
  run: (account: Account) => Promise<void>,
) {
  const url = `${root}/team/chat`;
  const user = await getCurrentAccountId(url);
  if (!user) throw Error("Missing signed account for selection test");
  const account = await openAccountRestConnection(url, user);
  try {
    await run(account);
  } finally {
    await account.close();
  }
}

export async function seedSidebarSelection(root: string) {
  await withSavedAccount(root, async (account) => {
    const directory = await account.readJoinedTeams();
    const sidebar = await account.readTeamSidebar(teamId);
    const room = sidebar?.data.channels.find(
      ({ id, kind, deleteAt }) =>
        id === channelId && kind === "O" && deleteAt === 0,
    );
    if (
      !directory ||
      !sidebar ||
      !room ||
      sidebar.selection.kind !== "channel" ||
      sidebar.selection.channelId !== channelId
    )
      throw Error("Missing current channel before saving the sidebar list");
    const { rid } = account;
    await storeTeams(account, [
      ...directory.teams,
      {
        id: otherTeam,
        name: "selection-fixture",
        displayName: "Selection fixture",
        preferenceRank: null,
      },
    ]);
    const load = await invoke<number>("begin_sidebar_load", {
      rid,
      teamId: otherTeam,
    });
    if (
      !(await invoke<boolean>("store_team_sidebar", {
        rid,
        load,
        data: { channels: [{ ...room, id: otherChannel }], categories: [] },
      }))
    )
      throw Error("Selection fixture could not publish the other sidebar");
    const other = await account.readTeamSidebar(otherTeam);
    if (
      other?.selection.kind !== "initial" ||
      other.selection.version === sidebar.selection.version ||
      (await account.replaceSidebarSelection(
        otherTeam,
        sidebar.selection.version,
        list,
      )) ||
      !(await account.selectSidebarChannel(otherTeam, otherChannel))
    )
      throw Error("A selection token was accepted for another team");

    const url = `${root}/team/chat`;
    const user = await getCurrentAccountId(url);
    if (!user)
      throw Error("Missing second account connection for selection test");
    const retired = await openAccountRestConnection(url, user);
    await retired.close();
    const refusal = await invoke("replace_sidebar_selection", {
      rid: retired.rid,
      teamId,
      expectedVersion: sidebar.selection.version,
      destination: list,
      mode: "chooseActive",
    }).catch((reason: unknown) => reason);
    if (refusal !== "unknown_connection")
      throw Error("A retired connection could write a selection");
    if (
      !(await account.replaceSidebarSelection(
        teamId,
        sidebar.selection.version,
        list,
      ))
    )
      throw Error("The signed connection could not save its list selection");
    console.log(
      "Signed sidebar fixture saved explicit list, isolated second team and rejected retired resource.",
    );
  });
}

export async function checkRestoredSidebarSelection(root: string) {
  await withSavedAccount(root, async (account) => {
    const sidebar = await account.readTeamSidebar(teamId);
    const other = await account.readTeamSidebar(otherTeam);
    if (
      sidebar?.selection.kind !== "list" ||
      sidebar.selectedChannel !== null ||
      !sidebar.data.channels.some(
        ({ id, kind, deleteAt }) =>
          id === channelId && kind === "O" && deleteAt === 0,
      ) ||
      other?.selection.kind !== "channel" ||
      other.selection.channelId !== otherChannel
    )
      throw Error(
        "Native restart lost the explicit list, viable channel or independent team choice",
      );
    const directory = await account.readJoinedTeams();
    if (!directory || !(await account.selectSidebarChannel(teamId, channelId)))
      throw Error("Ordinary selection could not leave the restored list");
    await storeTeams(
      account,
      directory.teams.filter(({ id }) => id !== otherTeam),
    );
    console.log(
      "New native process restored the explicit sidebar list and preserved the other team's chosen conversation.",
    );
  });
}
