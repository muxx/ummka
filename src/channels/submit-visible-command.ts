import type { DraftLocation } from "../mattermost/native-rest.ts";
import type { LeaveCommand } from "./use-composer-leave.tsx";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

const localCommands = new Set(["/shortcuts", "/settings", "/marketplace"]);

export type OpenCommandSearch = (
  terms: string,
  origin: AbortSignal,
  onOpened: () => void,
  opener: HTMLElement | null,
) => Promise<boolean>;

export async function submitVisibleCommand(
  account: Pick<WorkspaceConnection, "submitDraftCommand" | "saveDraft">,
  location: DraftLocation & { teamId: string },
  draft: {
    message: string;
    revision: string;
    isCurrent: () => boolean;
    opener: HTMLElement | null;
    announce?: (text: string) => void;
    group?: symbol;
  },
  signal: AbortSignal,
  unauthorized: () => void,
  openSearch: OpenCommandSearch,
  leave: LeaveCommand,
) {
  signal.throwIfAborted();
  // The WebApp recognizes its local command up to the first ASCII space.
  const [name] = draft.message.split(" ", 1);
  const trigger = name.toLowerCase();
  if (trigger === "/search") {
    let cleared: Promise<{ error: unknown } | null> | undefined;
    await openSearch(
      draft.message.slice(name.length + 1),
      signal,
      () => {
        // Replacing the detail pane unmounts the originating thread editor.
        if (!signal.aborted && draft.isCurrent())
          cleared = account
            .saveDraft({
              channelId: location.channelId,
              rootId: location.rootId,
              expectedRevision: draft.revision,
              message: "",
            })
            .then(
              () => null,
              (error: unknown) => ({ error }),
            );
      },
      draft.opener,
    );
    const failure = await cleared;
    if (failure) {
      if (failure.error !== "history_storage_unavailable") throw failure.error;
      return { kind: "search", draftClearFailed: true } as const;
    }
    return { kind: "search" } as const;
  }
  if (trigger === "/leave") {
    await leave(
      { channelId: location.channelId, rootId: location.rootId },
      draft,
      signal,
    );
    return { kind: "leave" } as const;
  }
  if (localCommands.has(trigger))
    return { kind: "localCommand", trigger } as const;
  const answer = await account.submitDraftCommand(location, draft.revision);
  if (
    !signal.aborted &&
    answer.kind === "answered" &&
    answer.result.kind === "unauthorized"
  )
    unauthorized();
  return { kind: "command", answer } as const;
}
