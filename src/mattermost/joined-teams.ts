import type { loadAccountDirectory } from "./navigation-data.ts";

export type JoinedTeam = {
  id: string;
  name: string;
  displayName: string;
  preferenceRank: number | null;
  roles?: string;
  groupConstrained?: boolean;
  lastTeamIconUpdate?: number;
};

export type JoinedTeams = { teams: JoinedTeam[]; selectedTeam: string | null };
export type VerifiedTeamIcon = { version: number; revision: number };

export function projectJoinedTeams({
  teams,
  preferences,
}: Pick<
  Awaited<ReturnType<typeof loadAccountDirectory>>,
  "teams" | "preferences"
>): JoinedTeam[] {
  const order = preferences.find(
    (preference) =>
      preference.category === "teams_order" && preference.name === "",
  )?.value;
  const ranks = new Map<string, number>();
  for (const [index, id] of (order?.split(",") ?? []).entries()) {
    if (!ranks.has(id)) ranks.set(id, index);
  }
  return teams.map(({ team, membership }) => ({
    id: team.id,
    name: team.name,
    groupConstrained: team.groupConstrained === true,
    displayName: team.displayName,
    preferenceRank: ranks.get(team.id) ?? null,
    ...(membership.roles === undefined ? {} : { roles: membership.roles }),
    ...(team.lastTeamIconUpdate
      ? { lastTeamIconUpdate: team.lastTeamIconUpdate }
      : {}),
  }));
}

export function orderJoinedTeams(teams: readonly JoinedTeam[], locale: string) {
  const collator = new Intl.Collator(locale, { numeric: true });
  return [...teams].sort((left, right) => {
    if (left.preferenceRank !== right.preferenceRank) {
      if (left.preferenceRank === null) return 1;
      if (right.preferenceRank === null) return -1;
      return left.preferenceRank - right.preferenceRank;
    }
    return left.displayName === right.displayName
      ? collator.compare(left.name, right.name)
      : collator.compare(left.displayName, right.displayName);
  });
}
