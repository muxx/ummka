import type { TeamMemberAction } from "../mattermost/team-membership-write.ts";

type Membership =
  | { kind: "hidden" | "absent" }
  | { kind: "member"; admin: boolean; guest?: boolean };

export function observedMemberAction(
  action: TeamMemberAction,
  value: Membership,
) {
  if (value.kind === "hidden") return "hidden";
  if (value.kind === "absent")
    return action.kind === "remove" ? "applied" : "departed";
  if (action.kind === "role" && value.kind === "member") {
    if (value.guest) return "ineligible";
    if (value.admin === action.admin) return "applied";
  }
  return "not-applied";
}
