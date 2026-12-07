import { invoke } from "@tauri-apps/api/core";
import { openPostNavigation } from "../../src/channels/post-navigation.ts";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import type { TeamSidebar } from "../../src/mattermost/team-sidebar.ts";

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;

export async function checkMembershipChanges(
  account: Account,
  teamId: string,
  userId: string,
) {
  const original = await account.readTeamSidebar(teamId);
  const template = original?.data.channels[0];
  if (!original || !template) throw Error("Missing prefixed account sidebar");
  const channelId = "l".repeat(26);
  const direct = "j".repeat(26);
  const peer = await openAccountRestConnection(account.basePath, userId);
  async function publish(data: TeamSidebar["data"]) {
    const rid = account.rid;
    const load = await invoke<number>("begin_sidebar_load", { rid, teamId });
    if (!(await invoke<boolean>("store_team_sidebar", { rid, load, data })))
      throw Error("Could not publish the membership fixture");
  }
  const begin = (
    connection: Account,
    change: "join" | "leave",
    id = channelId,
    team = teamId,
  ) =>
    invoke<number | null>("begin_channel_membership_change", {
      rid: connection.rid,
      teamId: team,
      channelId: id,
      change,
    });
  async function known(connection: Account, change: "join" | "leave") {
    const receipt = await begin(connection, change);
    if (receipt === null)
      throw Error("Missing membership receipt for a known channel");
    return receipt;
  }
  const apply = (rid: number, receipt: number) =>
    invoke<boolean>("apply_channel_membership_change", { rid, receipt });
  const release = (rid: number, receipt: number) =>
    invoke<void>("release_channel_membership_change", { rid, receipt });
  async function expectFailure(result: Promise<unknown>, reason: string) {
    try {
      await result;
    } catch (cause) {
      if (cause === reason) return;
      throw cause;
    }
    throw Error(`Expected ${reason} from membership change`);
  }
  try {
    await publish({
      ...original.data,
      channels: [
        ...original.data.channels,
        { ...template, id: channelId, kind: "P" },
        { ...template, id: direct, kind: "D" },
      ],
    });
    await expectFailure(
      begin(account, "leave", channelId, "x".repeat(26)),
      "invalid_directory",
    );
    if ((await begin(account, "leave", direct)) !== null)
      throw Error("An unrelated channel obtained a membership receipt");
    const location = { channelId };
    const text = "draft in the departing fixture channel";
    const saved = await account.saveDraft({
      ...location,
      expectedRevision: null,
      message: text,
    });
    if (saved.kind !== "saved") throw Error("Could not save the fixture draft");

    const released = await known(account, "leave");
    await release(account.rid, released);
    await expectFailure(
      apply(account.rid, released),
      "unknown_membership_change",
    );
    const earlier = await known(account, "leave");
    const latest = await known(peer, "join");
    if (!(await apply(peer.rid, latest)) || (await apply(account.rid, earlier)))
      throw Error(
        "A later membership change lost precedence across connections",
      );
    if ((await account.readDraft(location)).message !== text)
      throw Error("An abandoned or superseded leave removed the draft");
    await release(peer.rid, latest);
    await release(account.rid, earlier);

    const leaving = await known(account, "leave");
    await expectFailure(apply(peer.rid, leaving), "unknown_membership_change");
    await expectFailure(
      release(peer.rid, leaving),
      "unknown_membership_change",
    );
    if (
      !(await apply(account.rid, leaving)) ||
      (await apply(account.rid, leaving))
    )
      throw Error("The same departure was not applied exactly once");
    await release(account.rid, leaving);
    const sidebar = await peer.readTeamSidebar(teamId);
    if (
      !sidebar ||
      sidebar.data.channels.some((row) => row.id === channelId) ||
      !sidebar.data.channels.some((row) => row.id === template.id) ||
      (await peer.readDraft(location)).message !== ""
    )
      throw Error(
        "Channel departure did not remove exactly the selected history",
      );

    const returning = await known(peer, "join");
    if (!(await apply(peer.rid, returning)))
      throw Error("Could not rejoin the known channel");
    await release(peer.rid, returning);
    const fresh = await account.readDraft(location);
    if (
      !fresh.revision ||
      fresh.revision === saved.draft.revision ||
      (
        await account.saveDraft({
          ...location,
          expectedRevision: fresh.revision,
          message: "after rejoin",
        })
      ).kind !== "saved"
    )
      throw Error("A fresh editor could not save after rejoining");
    const target = { kind: "channel", id: channelId, teamId } as const;
    await expectFailure(
      account.changeOwnMembership(
        { ...target, teamId: "x".repeat(26) },
        "leave",
      ),
      "invalid_directory",
    );
    if ((await peer.readDraft(location)).message !== "after rejoin")
      throw Error("A membership write for another team affected local history");

    const firstJoin = await account.changeOwnMembership(
      { ...target, id: "w".repeat(26) },
      "join",
    );
    if (
      firstJoin.kind !== "applied" ||
      !("local" in firstJoin) ||
      firstJoin.local !== "notTracked"
    )
      throw Error(
        "A first-time join attempted to modify previously unknown history",
      );
    const left = await account.changeOwnMembership(target, "leave");
    if (
      left.kind !== "applied" ||
      "local" in left ||
      (await peer.readDraft(location)).message !== ""
    )
      throw Error(
        "The ordinary signed leave failed to clear the confirmed local membership",
      );
    // The link resolves its own team while a different team is selected.
    const postId = "y".repeat(26);
    const navigation = openPostNavigation(
      peer,
      { kind: "post", id: postId },
      "x".repeat(26),
      async () => {
        throw Error(
          "A public channel in a joined team unexpectedly asked for consent",
        );
      },
    );
    const restored = await navigation.open();
    if (
      restored.target.kind !== "ready" ||
      restored.target.channelId !== channelId ||
      restored.target.postId !== postId ||
      restored.target.teamId !== teamId ||
      restored.joined.length !== 1 ||
      restored.joined[0]?.id !== channelId ||
      restored.joined[0]?.kind !== "channel" ||
      (
        await peer.saveDraft({
          ...location,
          expectedRevision: (await peer.readDraft(location)).revision,
          message: "after signed rejoin",
        })
      ).kind !== "saved"
    )
      throw Error("A confirmed signed rejoin did not reopen the local editor");

    const finalLeave = await known(account, "leave");
    if (!(await apply(account.rid, finalLeave)))
      throw Error("Could not remove the temporary channel");
    await release(account.rid, finalLeave);
    await publish(original.data);
  } finally {
    await peer.close();
  }
}
