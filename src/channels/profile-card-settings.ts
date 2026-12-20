import { createContext } from "react";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { authorsFor } from "./warm-author-profiles.ts";

// Only the profile editor needs the full workspace.
export const ProfileWorkspace = createContext<TeamWorkspace | undefined>(
  undefined,
);

export const ProfileCardSettings = createContext<{
  readerZone?: string;
  workspace?: Pick<
    TeamWorkspace,
    "connection" | "online" | "policy" | "sessionIssue" | "userId"
  >;
  statusProfiles?: ReturnType<typeof authorsFor>;
}>({});
