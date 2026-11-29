import {
  ChannelsApi,
  type Configuration,
  TeamsApi,
} from "../../vendor/mattermost/index.js";
import { isMattermostId } from "./model-fields.ts";
import { mutationFailure } from "./mutation-error.ts";

export type MembershipTarget = { kind: "team" | "channel"; id: string };
export type MembershipChange = "join" | "leave";

export async function changeOwnMembership(
  config: Configuration,
  userId: string,
  target: MembershipTarget,
  change: MembershipChange,
  signal?: AbortSignal,
) {
  if (
    !isMattermostId(userId) ||
    !isMattermostId(target.id) ||
    (target.kind !== "channel" && target.kind !== "team") ||
    (change !== "join" && change !== "leave")
  )
    throw new TypeError("Invalid Mattermost membership change.");

  signal?.throwIfAborted();
  const init = { signal };
  const id = target.id;
  let confirmed: boolean;
  try {
    if (change === "leave") {
      const reply =
        target.kind === "team"
          ? await new TeamsApi(config).removeTeamMemberRaw(
              {
                teamId: id,
                userId,
              },
              init,
            )
          : await new ChannelsApi(config).removeUserFromChannelRaw(
              {
                channelId: id,
                userId,
              },
              init,
            );
      const body = await reply.value();
      confirmed = reply.raw.status === 200 && body?.status === "OK";
    } else if (target.kind === "team") {
      const reply = await new TeamsApi(config).addTeamMemberRaw(
        {
          teamId: id,
          addTeamMemberRequest: { teamId: id, userId },
        },
        init,
      );
      const member = await reply.value();
      confirmed =
        reply.raw.status === 201 &&
        member?.teamId === id &&
        member.userId === userId &&
        member.deleteAt === 0;
    } else {
      const reply = await new ChannelsApi(config).addChannelMemberRaw(
        {
          channelId: id,
          addChannelMemberRequest: { userId },
        },
        init,
      );
      const member = await reply.value();
      confirmed =
        reply.raw.status === 201 &&
        member?.channelId === id &&
        member.userId === userId;
    }
    return confirmed
      ? ({ kind: "applied" } as const)
      : ({ kind: "unconfirmed" } as const);
  } catch (error) {
    signal?.throwIfAborted();
    return mutationFailure(error);
  }
}
