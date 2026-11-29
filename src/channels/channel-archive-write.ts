import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { type WorkspaceRead, workspaceFailure } from "./workspace-data.ts";

type Account = Pick<WorkspaceConnection, "changeTeamChannelArchive">;
type Room = TeamSidebar["data"]["channels"][number];
export type ArchiveAction = Parameters<Account["changeTeamChannelArchive"]>[1];
type Receipt =
  | Awaited<ReturnType<Account["changeTeamChannelArchive"]>>
  | { kind: "session" };

export function openChannelArchiveChange(
  account: Account,
  teamId: string,
  channel: Pick<Room, "id" | "kind">,
  action: ArchiveAction,
) {
  const owner = new AbortController();
  const address = { teamId, channelId: channel.id };
  let sending = false;
  let received = false;
  let beforeRead: WorkspaceRead<TeamSidebar> | undefined;
  async function submit() {
    if (sending || received || owner.signal.aborted) return;
    sending = true;
    let result: Receipt;
    try {
      result = await account.changeTeamChannelArchive(
        address,
        action,
        owner.signal,
      );
    } catch (error) {
      const kind = workspaceFailure(error, "network");
      result = {
        kind:
          kind === "session" || kind === "unauthorized" ? kind : "unconfirmed",
      };
    } finally {
      sending = false;
    }
    if (owner.signal.aborted) return;
    if (result.kind === "applied" && result.channelId !== address.channelId)
      result = { kind: "unconfirmed" };
    received = result.kind === "applied" || result.kind === "unconfirmed";
    return result;
  }

  function beginRead(current: WorkspaceRead<TeamSidebar>) {
    if (!received || beforeRead || owner.signal.aborted) return false;
    beforeRead = current;
    return true;
  }

  function finishRead(result: WorkspaceRead<TeamSidebar>) {
    if (
      !beforeRead ||
      result === beforeRead ||
      owner.signal.aborted ||
      result.status === "loading" ||
      result.status === "refreshing"
    )
      return;
    beforeRead = undefined;
    if (result.status === "session" || result.status === "unauthorized") return;
    if (result.status === "forbidden") return "missing" as const;
    if (result.status !== "ready" || !result.value) return "failed" as const;
    const row = result.value.data.channels.find(
      ({ id }) => id === address.channelId,
    );
    if (!row || row.kind !== channel.kind) return "missing" as const;
    if (row.deleteAt > 0 === (action === "archive")) return "changed" as const;
    received = false;
    return "unchanged" as const;
  }

  return { submit, beginRead, finishRead, close: () => owner.abort() };
}
