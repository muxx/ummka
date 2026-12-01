import type { DraftLocation } from "./native-rest.ts";
import type { ChannelTypingPolicy } from "./workspace-server.ts";

export function composerTyping(
  readPolicy: () => ChannelTypingPolicy | null,
  send: (
    channelId: string,
    rootId?: string,
    teamId?: string | null,
  ) => Promise<boolean>,
  now = () => performance.now(),
) {
  let last: number | undefined;
  let pending = false;
  return async (
    { channelId, rootId }: DraftLocation,
    audience: number | undefined,
    teamId?: string | null,
  ) => {
    const policy = readPolicy();
    if (
      pending ||
      !policy?.enabled ||
      audience === undefined ||
      BigInt(audience) >= BigInt(policy.maxMembers)
    )
      return;
    const current = Math.trunc(now());
    if (
      last !== undefined &&
      BigInt(current - last) <= BigInt(policy.intervalMs)
    )
      return;
    pending = true;
    try {
      if (await send(channelId, rootId, teamId)) last = Math.trunc(now());
    } catch {
      // An ephemeral signal does not affect edits or draft persistence.
    } finally {
      pending = false;
    }
  };
}
