import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { type WorkspaceRead, workspaceFailure } from "./workspace-data.ts";

type Account = Pick<WorkspaceConnection, "createTeamChannel">;
type Create = Parameters<Account["createTeamChannel"]>[1];
type Receipt =
  | Awaited<ReturnType<Account["createTeamChannel"]>>
  | { kind: "session" };

/** One creation form owns one account, team and receipt. */
export function openChannelManagementWrite(account: Account, teamId: string) {
  const owner = new AbortController();
  let sending = false;
  let closedToWrites = false;
  let created: { channelId: string; type: Create["type"] } | undefined;
  let beforeRead: WorkspaceRead<TeamSidebar> | undefined;

  async function submit(draft: Create, online: boolean, allowed: boolean) {
    if (
      !online ||
      !allowed ||
      sending ||
      closedToWrites ||
      owner.signal.aborted
    )
      return;
    const fields = { ...draft };
    sending = true;
    const { signal } = owner;
    let receipt: Receipt;
    try {
      receipt = await account.createTeamChannel(teamId, fields, signal);
    } catch (error) {
      const kind = workspaceFailure(error, "network");
      receipt = {
        kind:
          kind === "session" || kind === "unauthorized" ? kind : "unconfirmed",
      };
    } finally {
      sending = false;
    }
    if (signal.aborted) return;
    closedToWrites = receipt.kind !== "refused";
    if (receipt.kind === "applied")
      created = { channelId: receipt.channelId, type: fields.type };
    return receipt;
  }

  function beginRead(current: WorkspaceRead<TeamSidebar>) {
    if (!created || beforeRead || owner.signal.aborted) return false;
    beforeRead = current;
    return true;
  }

  function finishRead(result: WorkspaceRead<TeamSidebar>) {
    if (
      !created ||
      !beforeRead ||
      beforeRead === result ||
      result.status === "loading" ||
      result.status === "refreshing" ||
      owner.signal.aborted
    )
      return;
    beforeRead = undefined;
    if (result.status === "session" || result.status === "unauthorized")
      return { kind: result.status };
    if (result.status !== "ready" || !result.value)
      return { kind: "readFailed" as const };
    const { channelId, type } = created;
    const row = result.value.data.channels.find(({ id }) => id === channelId);
    return row?.kind === type && row.deleteAt === 0
      ? { kind: "ready" as const, channel: row }
      : { kind: "missing" as const };
  }

  return { submit, beginRead, finishRead, close: () => owner.abort() };
}
