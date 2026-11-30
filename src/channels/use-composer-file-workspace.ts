import { useEffect, useEffectEvent, useState } from "react";
import { isAndroid, usesMacOSOverlay } from "../build-platform.ts";
import type { DraftLocation } from "../mattermost/native-rest.ts";
import {
  type ComposerFiles,
  createComposerFileWorkspace,
  type DraftFile,
} from "./composer-file-workspace.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

export function useComposerFileWorkspace(
  connection: WorkspaceConnection,
  teamId: string,
  onFailure: (place: DraftLocation, name: string, files: DraftFile[]) => void,
) {
  const [current, setCurrent] = useState<{
    connection: WorkspaceConnection;
    teamId: string;
    files: ComposerFiles;
  } | null>(null);
  const failed = useEffectEvent(onFailure);
  useEffect(() => {
    if (!isAndroid && !usesMacOSOverlay) return;
    const files = createComposerFileWorkspace(
      () => connection.openDraftFileWorkspace(),
      (place, name, failedFiles) => failed(place, name, failedFiles),
      teamId,
    );
    setCurrent({ connection, teamId, files });
    return files.close;
  }, [connection, teamId]);
  if (current?.connection === connection && current.teamId === teamId)
    return current.files;
  return null;
}
