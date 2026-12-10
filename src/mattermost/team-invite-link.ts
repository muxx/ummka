import {
  type Configuration,
  ResponseError,
  TeamsApi,
} from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";
import { mutationFailure } from "./mutation-error.ts";

export function teamInviteUrl(basePath: string, inviteId: string) {
  const link = new URL(`${basePath}/signup_user_complete/`);
  link.searchParams.set("id", inviteId);
  return link.href;
}

export async function readTeamInviteLink(
  config: Configuration,
  teamId: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (!isMattermostId(teamId))
    throw new TypeError("Invalid Mattermost team ID.");
  try {
    const team = await new TeamsApi(config).getTeam({ teamId }, { signal });
    signal.throwIfAborted();
    if (
      team?.id !== teamId ||
      !isMattermostTime(team.deleteAt, 0) ||
      (team.groupConstrained != null &&
        typeof team.groupConstrained !== "boolean")
    )
      throw new TypeError("Unexpected Mattermost team invite response.");
    const { inviteId } = team;
    if (
      team.deleteAt > 0 ||
      team.groupConstrained ||
      inviteId == null ||
      inviteId === ""
    )
      return null;
    if (!isMattermostId(inviteId))
      throw new TypeError("Invalid Mattermost team invite code.");
    return teamInviteUrl(config.basePath, inviteId);
  } catch (error) {
    if (error instanceof ResponseError && error !== signal.reason)
      await releaseErrorBody(error);
    signal.throwIfAborted();
    throw error;
  }
}

export async function regenerateTeamInviteLink(
  config: Configuration,
  teamId: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (!isMattermostId(teamId))
    throw new TypeError("Invalid Mattermost team ID.");
  try {
    const reply = await new TeamsApi(config).regenerateTeamInviteIdRaw(
      { teamId },
      { signal },
    );
    if (reply.raw.status !== 200) {
      await reply.raw.body?.cancel();
      return { kind: "unconfirmed" } as const;
    }
    const team = await reply.value();
    signal.throwIfAborted();
    return team?.id === teamId && isMattermostId(team.inviteId)
      ? ({
          kind: "applied",
          url: teamInviteUrl(config.basePath, team.inviteId),
        } as const)
      : ({ kind: "unconfirmed" } as const);
  } catch (error) {
    signal.throwIfAborted();
    const failure = await mutationFailure(error);
    signal.throwIfAborted();
    if (failure.kind !== "refused") return failure;
    const { status, code } = failure.refusal;
    // The server can fail while broadcasting an already-applied change.
    return status === 403 ||
      (status === 404 && code === "app.team.get.find.app_error") ||
      (status === 400 && code === "app.team.update.find.app_error")
      ? failure
      : ({ kind: "unconfirmed" } as const);
  }
}
