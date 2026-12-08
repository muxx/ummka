import {
  type ChannelsApi,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import { isMattermostId } from "./model-fields.ts";
import { mutationFailure, readMutationRefusal } from "./mutation-error.ts";

type Address = { channelId: string; userId: string };
export type ChannelMemberAction =
  | { kind: "add" | "remove" }
  | { kind: "role"; admin: boolean };

export async function confirmedChannelMembership(
  channels: ChannelsApi,
  address: Address,
  adding: boolean,
  signal?: AbortSignal,
) {
  if (adding) {
    const reply = await channels.addChannelMemberRaw(
      {
        channelId: address.channelId,
        addChannelMemberRequest: { userId: address.userId },
      },
      { signal },
    );
    const member = await reply.value();
    return (
      reply.raw.status === 201 &&
      member?.channelId === address.channelId &&
      member.userId === address.userId
    );
  }
  const reply = await channels.removeUserFromChannelRaw(address, { signal });
  const result = await reply.value();
  return reply.raw.status === 200 && result?.status === "OK";
}

async function readAddressedMember(
  channels: ChannelsApi,
  address: Address,
  signal?: AbortSignal,
) {
  const reply = await channels.getChannelMemberRaw(address, { signal });
  if (reply.raw.status !== 200) {
    await reply.raw.body?.cancel();
    throw TypeError("Mattermost did not confirm the requested channel member.");
  }
  const member = await reply.value();
  signal?.throwIfAborted();
  if (
    member?.channelId !== address.channelId ||
    member.userId !== address.userId
  ) {
    throw new TypeError("Mattermost returned a different channel member.");
  }
  return member;
}

export async function readChannelMemberState(
  channels: ChannelsApi,
  address: Address,
  signal?: AbortSignal,
) {
  if (!isMattermostId(address.channelId) || !isMattermostId(address.userId))
    throw new TypeError("Invalid Mattermost channel member address.");
  signal?.throwIfAborted();
  try {
    const member = await readAddressedMember(channels, address, signal);
    if (typeof member.schemeAdmin !== "boolean")
      throw TypeError("Mattermost did not confirm the channel member's role.");
    return { kind: "member", admin: member.schemeAdmin } as const;
  } catch (error) {
    if (!(error instanceof ResponseError)) throw error;
    if (signal?.aborted || error.response.status !== 404) {
      await releaseErrorBody(error);
      signal?.throwIfAborted();
      throw error;
    }
    const refusal = await readMutationRefusal(error.response);
    signal?.throwIfAborted();
    if (refusal?.code !== "app.channel.get_member.missing.app_error")
      throw error;
    return { kind: "absent" } as const;
  }
}

async function changeChannelAdmin(
  channels: ChannelsApi,
  address: Address,
  admin: boolean,
  signal?: AbortSignal,
) {
  const member = await readAddressedMember(channels, address, signal);
  if (member.schemeGuest !== false || member.schemeUser !== true) return false;
  const reply = await channels.updateChannelMemberSchemeRolesRaw(
    {
      ...address,
      updateChannelMemberSchemeRolesRequest: {
        schemeUser: member.schemeUser,
        schemeAdmin: admin,
      },
    },
    { signal },
  );
  const status = await reply.value();
  signal?.throwIfAborted();
  return reply.raw.status === 200 && status?.status === "OK";
}

export async function changeChannelMember(
  channels: ChannelsApi,
  accountId: string,
  address: Address,
  action: ChannelMemberAction,
  signal?: AbortSignal,
) {
  if (
    !isMattermostId(accountId) ||
    !isMattermostId(address.channelId) ||
    !isMattermostId(address.userId) ||
    address.userId === accountId ||
    !(
      action.kind === "add" ||
      action.kind === "remove" ||
      (action.kind === "role" && typeof action.admin === "boolean")
    )
  ) {
    throw new TypeError("Invalid Mattermost channel member change.");
  }
  signal?.throwIfAborted();
  try {
    const applied =
      action.kind === "role"
        ? await changeChannelAdmin(channels, address, action.admin, signal)
        : await confirmedChannelMembership(
            channels,
            address,
            action.kind === "add",
            signal,
          );
    signal?.throwIfAborted();
    return applied
      ? ({ kind: "applied" } as const)
      : ({ kind: "unconfirmed" } as const);
  } catch (error) {
    signal?.throwIfAborted();
    return mutationFailure(error);
  }
}
