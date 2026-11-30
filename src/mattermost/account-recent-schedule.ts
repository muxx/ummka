import {
  type Configuration,
  FetchError,
  type Preference,
} from "../../vendor/mattermost/index.js";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";
import { writeOwnPreferences } from "./preference-write.ts";

const category = "scheduled_posts";
const name = "recently_used_custom_time";

export type RecentSchedulePreference = {
  scheduledAt: number;
  updatedAt: number;
};

export function isRecentSchedulePreference(
  choice: RecentSchedulePreference,
): boolean {
  return (
    isMattermostTime(choice.scheduledAt, 1) &&
    isMattermostTime(choice.updatedAt, 1)
  );
}

export function projectRecentSchedule(
  rows: readonly Preference[],
): RecentSchedulePreference | null {
  const raw = rows.find(
    (row) => row.category === category && row.name === name,
  )?.value;
  if (!raw) return null;
  try {
    const pair: { timestamp?: unknown; update_at?: unknown } | null =
      JSON.parse(raw);
    const scheduledAt = pair?.timestamp;
    const updatedAt = pair?.update_at;
    return isMattermostTime(scheduledAt, 1) && isMattermostTime(updatedAt, 1)
      ? { scheduledAt, updatedAt }
      : null;
  } catch {
    return null;
  }
}

export function updateRecentSchedulePreference(
  config: Configuration,
  userId: string,
  choice: RecentSchedulePreference,
  signal?: AbortSignal,
  reservation?: number,
) {
  signal?.throwIfAborted();
  if (!isMattermostId(userId) || !isRecentSchedulePreference(choice))
    throw new TypeError("Invalid Mattermost recent schedule preference.");
  return writeOwnPreferences(
    config,
    [
      {
        userId,
        category,
        name,
        value: JSON.stringify({
          timestamp: choice.scheduledAt,
          update_at: choice.updatedAt,
        }),
      },
    ],
    signal,
    reservation,
  ).catch((error: unknown) => {
    if (
      error instanceof FetchError &&
      error.cause.cause === "superseded_preference"
    )
      return "superseded" as const;
    throw error;
  });
}
