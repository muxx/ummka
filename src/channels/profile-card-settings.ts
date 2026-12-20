import { createContext } from "react";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { PostAuthorPolicy } from "./PostAuthor.tsx";
import type { authorsFor } from "./warm-author-profiles.ts";

// Only the profile editor needs the full workspace.
export const ProfileWorkspace = createContext<TeamWorkspace | undefined>(
  undefined,
);

export const ProfileCardSettings = createContext<{
  readerZone?: string;
  presence?: Pick<TeamWorkspace, "connection" | "sessionIssue" | "userId">;
  authorPolicy?: PostAuthorPolicy;
  statusProfiles?: ReturnType<typeof authorsFor>;
}>({});
