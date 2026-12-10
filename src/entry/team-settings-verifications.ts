import { canonicalServerUrl } from "../mattermost/server-url.ts";

export type TeamIconVerification = {
  action: "upload" | "removal";
  applied: boolean;
};
export type TeamInviteVerification = { previous: string; confirmed: boolean };
export type TeamSettingsVerifications = {
  icons: Map<string, TeamIconVerification>;
  invitationLinks: Map<string, TeamInviteVerification>;
  invalidatedInvitationLinks: Map<string, Set<string>>;
};

export function createTeamSettingsVerifications() {
  const accounts = new Map<
    string,
    { userId: string; verifications: TeamSettingsVerifications }
  >();
  return {
    bind(serverUrl: string, userId: string) {
      const key = canonicalServerUrl(serverUrl);
      const current = accounts.get(key);
      if (current?.userId === userId) return current.verifications;
      const verifications: TeamSettingsVerifications = {
        icons: new Map(),
        invitationLinks: new Map(),
        invalidatedInvitationLinks: new Map(),
      };
      accounts.set(key, { userId, verifications });
      return verifications;
    },
    retire(serverUrl: string, userId?: string) {
      const key = canonicalServerUrl(serverUrl);
      const current = accounts.get(key);
      if (current && (userId === undefined || current.userId === userId))
        accounts.delete(key);
    },
  };
}
