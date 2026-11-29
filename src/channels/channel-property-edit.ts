import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { type WorkspaceRead, workspaceFailure } from "./workspace-data.ts";

type Account = Pick<WorkspaceConnection, "patchTeamChannel">;
type Channel = TeamSidebar["data"]["channels"][number];
export const propertyFields = [
  "displayName",
  "name",
  "header",
  "purpose",
] as const;
export type PropertyField = (typeof propertyFields)[number];
export type ChannelProperties = Pick<Channel, PropertyField>;
type Patch = Partial<ChannelProperties>;
type Receipt =
  | Awaited<ReturnType<Account["patchTeamChannel"]>>
  | { kind: "session" };

export function changedChannelProperties(
  initial: ChannelProperties,
  draft: ChannelProperties,
  current: ChannelProperties = initial,
) {
  const patch: Patch = {};
  for (const field of propertyFields) {
    if (
      draft[field] === initial[field] ||
      (field === "name" && initial.name === "town-square")
    )
      continue;
    const value = field === "name" ? draft[field] : draft[field].trim();
    if (value !== initial[field] && value !== current[field])
      patch[field] = value;
  }
  return patch;
}

export function openChannelPropertyEdit(
  account: Account,
  teamId: string,
  channel: Pick<Channel, "id" | "kind">,
) {
  const owner = new AbortController();
  const address = { teamId, channelId: channel.id };
  let pending = false;
  let written: { patch: Patch; confirmed: boolean } | undefined;
  let readFrom: WorkspaceRead<TeamSidebar> | undefined;

  async function save(patch: Patch) {
    if (pending || written || owner.signal.aborted) return;
    const fields = { ...patch };
    pending = true;
    let receipt: Receipt;
    try {
      receipt = await account.patchTeamChannel(address, fields, owner.signal);
    } catch (error) {
      const kind = workspaceFailure(error, "network");
      receipt = {
        kind:
          kind === "session" || kind === "unauthorized" ? kind : "unconfirmed",
      };
    } finally {
      pending = false;
    }
    if (owner.signal.aborted) return;
    if (receipt.kind === "applied" && receipt.channelId !== address.channelId)
      receipt = { kind: "unconfirmed" };
    if (receipt.kind === "applied" || receipt.kind === "unconfirmed")
      written = { patch: fields, confirmed: receipt.kind === "applied" };
    return receipt;
  }

  function beginRead(current: WorkspaceRead<TeamSidebar>) {
    if (!written || readFrom || owner.signal.aborted) return false;
    readFrom = current;
    return true;
  }

  function finishRead(result: WorkspaceRead<TeamSidebar>) {
    if (
      !written ||
      !readFrom ||
      readFrom === result ||
      owner.signal.aborted ||
      result.status === "loading" ||
      result.status === "refreshing"
    )
      return;
    readFrom = undefined;
    if (result.status === "session" || result.status === "unauthorized") return;
    if (result.status === "forbidden") return { kind: "unavailable" as const };
    if (result.status !== "ready" || !result.value)
      return { kind: "readFailed" as const, confirmed: written.confirmed };
    const current = result.value.data.channels.find(
      ({ id }) => id === address.channelId,
    );
    if (!current || current.deleteAt !== 0 || current.kind !== channel.kind)
      return { kind: "unavailable" as const };
    if (written.confirmed) return { kind: "saved" as const };
    const different = propertyFields.filter(
      (field) =>
        written?.patch[field] !== undefined &&
        written.patch[field] !== current[field],
    );
    if (!different.length) return { kind: "saved" as const };
    written = undefined;
    return { kind: "conflict" as const, current, different };
  }

  return { save, beginRead, finishRead, close: () => owner.abort() };
}
