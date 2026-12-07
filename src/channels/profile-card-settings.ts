import { createContext } from "react";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { authorsFor } from "./warm-author-profiles.ts";

export const ProfileCardSettings = createContext<{
  readerZone?: string;
  workspace?: TeamWorkspace;
  statusProfiles?: ReturnType<typeof authorsFor>;
}>({});
