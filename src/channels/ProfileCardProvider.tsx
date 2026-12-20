import { type ReactNode, useMemo } from "react";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import {
  ProfileCardSettings,
  ProfileWorkspace,
} from "./profile-card-settings.ts";
import { authorsFor } from "./warm-author-profiles.ts";

export function ProfileCardProvider({
  workspace,
  readerZone,
  children,
}: {
  workspace: TeamWorkspace;
  readerZone?: string;
  children: ReactNode;
}) {
  const { connection, online, policy, sessionIssue, userId } = workspace;
  const server = policy.server.value;
  const allowPostIconOverride = server?.allowPostIconOverride;
  const allowPostUsernameOverride = server?.allowPostUsernameOverride;
  const statusProfiles = server?.customUserStatusesEnabled
    ? authorsFor(connection)
    : undefined;
  const enabled = online && server?.userStatusesEnabled;
  const settings = useMemo(
    () => ({
      presence: enabled ? { connection, sessionIssue, userId } : undefined,
      authorPolicy: { allowPostIconOverride, allowPostUsernameOverride },
      readerZone,
      statusProfiles,
    }),
    [
      connection,
      enabled,
      sessionIssue,
      userId,
      readerZone,
      statusProfiles,
      allowPostIconOverride,
      allowPostUsernameOverride,
    ],
  );
  return (
    <ProfileWorkspace value={workspace}>
      <ProfileCardSettings value={settings}>{children}</ProfileCardSettings>
    </ProfileWorkspace>
  );
}
