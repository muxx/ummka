import { vi } from "vitest";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

type Files = Awaited<ReturnType<WorkspaceConnection["openDraftFileWorkspace"]>>;

export function emptyNavigationDrafts() {
  return {
    subscribeToDraftChanges: vi.fn<
      WorkspaceConnection["subscribeToDraftChanges"]
    >(() => vi.fn()),
    refreshStoredSyncedDrafts: vi
      .fn<WorkspaceConnection["refreshStoredSyncedDrafts"]>()
      .mockResolvedValue(true),
    async openDraftFileWorkspace() {
      return {
        readWorkingDrafts: vi
          .fn<Files["readWorkingDrafts"]>()
          .mockResolvedValue({
            kind: "list",
            drafts: [],
            server: { kind: "available" },
          }),
        read: vi.fn<Files["read"]>().mockResolvedValue({
          files: [],
          channelDenial: null,
        }),
        close: vi.fn<Files["close"]>().mockResolvedValue(undefined),
      };
    },
  };
}
