import type { StoredPostFile } from "../mattermost/account-delivery.ts";
import type { DraftFile } from "./composer-file-workspace.ts";

export type DraftAttachment = DraftFile | StoredPostFile;

export function composerAttachments(
  retained: readonly StoredPostFile[],
  selected: readonly DraftFile[],
): DraftAttachment[] {
  const ids = new Set(retained.map(({ id }) => id));
  return [
    ...retained,
    ...selected.filter(
      ({ upload }) => upload.kind !== "ready" || !ids.has(upload.id),
    ),
  ];
}
