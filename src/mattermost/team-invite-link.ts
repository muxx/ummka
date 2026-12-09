import {
  type Configuration,
  ResponseError,
  TeamsApi,
} from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";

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
    const link = new URL(`${config.basePath}/signup_user_complete/`);
    link.searchParams.set("id", inviteId);
    return link.href;
  } catch (error) {
    if (error instanceof ResponseError && error !== signal.reason)
      await releaseErrorBody(error);
    signal.throwIfAborted();
    throw error;
  }
}
