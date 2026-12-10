import { canonicalServerUrl } from "../mattermost/server-url.ts";

export type TeamIconVerification = {
  action: "upload" | "removal";
  applied: boolean;
};

export function createTeamIconVerifications() {
  const accounts = new Map<
    string,
    { userId: string; teams: Map<string, TeamIconVerification> }
  >();
  return {
    bind(serverUrl: string, userId: string) {
      const key = canonicalServerUrl(serverUrl);
      const current = accounts.get(key);
      if (current?.userId === userId) return current.teams;
      const teams = new Map<string, TeamIconVerification>();
      accounts.set(key, { userId, teams });
      return teams;
    },
    retire(serverUrl: string, userId?: string) {
      const key = canonicalServerUrl(serverUrl);
      const current = accounts.get(key);
      if (current && (userId === undefined || current.userId === userId))
        accounts.delete(key);
    },
  };
}
