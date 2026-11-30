import { invoke } from "@tauri-apps/api/core";
import type { ScheduledPost } from "../../vendor/mattermost/index.js";
import type { accountScheduledPosts } from "./account-scheduled-posts.ts";

type StoredSchedule = {
  team: ScheduledPost[] | null;
  directChannels: ScheduledPost[] | null;
};

export function storedScheduledPosts(
  rid: number,
  readList: ReturnType<typeof accountScheduledPosts>["readScheduledPosts"],
  whileOpen: <T>(
    operation: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>,
) {
  return {
    readStoredScheduledPosts(teamId: string) {
      return whileOpen(() =>
        invoke<StoredSchedule>("read_stored_scheduled_posts", { rid, teamId }),
      );
    },

    refreshStoredScheduledPosts(
      teamId: string,
      includeDirectChannels: boolean,
      signal?: AbortSignal,
    ) {
      return whileOpen(async (active) => {
        active.throwIfAborted();
        const load = await invoke<number>("begin_schedule_load", {
          rid,
          teamId,
          includeDirectChannels,
        });
        let disposal: Promise<void> | undefined;
        const release = () =>
          (disposal ??= invoke<void>("cancel_schedule_load", {
            rid,
            load,
          }).catch((error: unknown) => {
            if (error !== "unknown_connection" && error !== "cancelled")
              throw error;
          }));
        const abort = () => void release().catch(() => {});
        active.addEventListener("abort", abort, { once: true });
        try {
          active.throwIfAborted();
          const snapshot = await readList(
            teamId,
            includeDirectChannels,
            active,
          );
          active.throwIfAborted();
          return await invoke<boolean>("publish_schedule", {
            rid,
            load,
            snapshot,
          });
        } finally {
          active.removeEventListener("abort", abort);
          try {
            await release();
          } finally {
            active.throwIfAborted();
          }
        }
      }, signal);
    },
  };
}
