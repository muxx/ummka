import { canonicalServerUrl } from "../mattermost/server-url.ts";
import type { TeamAccessDraft } from "../mattermost/team-access.ts";

export type TeamIconVerification = {
  action: "upload" | "removal";
  applied: boolean;
};
export type TeamInviteVerification = { previous: string };
export type TeamAccessVerification = {
  original: TeamAccessDraft;
  draft: TeamAccessDraft;
  previousInvitations: readonly string[];
  observedInvitations: Set<string>;
};
export type TeamSettingsVerifications = {
  icons: Map<string, TeamIconVerification>;
  invitationLinks: Map<string, TeamInviteVerification>;
  invalidatedInvitationLinks: Map<string, Set<string>>;
  expectedInvitationLinks: Map<string, string>;
  access: Map<string, TeamAccessVerification>;
};

export function isClosingTeamAccess(verification?: TeamAccessVerification) {
  return (
    verification?.original.allowOpenInvite === true &&
    !verification.draft.allowOpenInvite
  );
}

export function invalidateTeamInvitation(
  links: Map<string, Set<string>>,
  teamId: string,
  previous: string,
) {
  const invalidated = links.get(teamId);
  if (invalidated) invalidated.add(previous);
  else links.set(teamId, new Set([previous]));
}

export function observeExpectedInvitation(
  expectedLinks: Map<string, string> | undefined,
  teamId: string,
  link: string,
) {
  const expected = expectedLinks?.get(teamId);
  if (!expected) return true;
  if (link !== expected) return false;
  expectedLinks?.delete(teamId);
  return true;
}

export function emptyTeamSettingsVerifications(): TeamSettingsVerifications {
  return {
    icons: new Map(),
    invitationLinks: new Map(),
    invalidatedInvitationLinks: new Map(),
    expectedInvitationLinks: new Map(),
    access: new Map(),
  };
}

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
      const verifications = emptyTeamSettingsVerifications();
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
