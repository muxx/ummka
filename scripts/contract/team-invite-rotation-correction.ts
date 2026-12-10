import { isDeepStrictEqual } from "node:util";
import { type Fields, object } from "./objects.ts";

// Both pinned handlers require both grants before rotating the invitation code.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/team.go#L424-L437
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/team.go#L646-L659
export function correctTeamInviteRotation(source: Fields, newer: Fields) {
  const path = "/api/v4/teams/{team_id}/regenerate_invite_id";
  const id = "RegenerateTeamInviteId";
  const reference = object(object(newer[path], path).post, id);
  if (source.operationId !== id || !isDeepStrictEqual(source, reference))
    throw Error(
      "Review the pinned RegenerateTeamInviteId contract on both servers",
    );
  return {
    ...source,
    description:
      "Regenerates a team's invitation code. Requires an authenticated session and both `manage_team` and `invite_user` permissions for the team.",
  };
}
