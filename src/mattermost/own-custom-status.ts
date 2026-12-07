import {
  type Configuration,
  StatusApi,
  type UpdateUserCustomStatusRequest,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import { decodeCustomUserStatus } from "./custom-user-status.ts";
import {
  isMattermostEmojiName,
  isMattermostId,
  isMattermostTime,
} from "./model-fields.ts";

export type OwnCustomStatus = NonNullable<
  ReturnType<typeof decodeCustomUserStatus>
>;
export const statusDurations = [
  "",
  "thirty_minutes",
  "one_hour",
  "four_hours",
  "today",
  "this_week",
  "date_and_time",
] as const;
export type StatusDuration = (typeof statusDurations)[number];

export async function readOwnCustomStatus(
  config: Configuration,
  userId: string,
  signal?: AbortSignal,
) {
  const user = await new UsersApi(config).getUser({ userId: "me" }, { signal });
  signal?.throwIfAborted();
  if (
    !isMattermostId(userId) ||
    user.id !== userId ||
    !isMattermostTime(user.updateAt, 0)
  )
    throw TypeError("Unexpected own status profile.");
  const status = decodeCustomUserStatus(
    user.props && "customStatus" in user.props
      ? user.props.customStatus
      : undefined,
  );
  return {
    status,
    person: {
      id: userId,
      customStatus: { updateAt: user.updateAt, status: status?.status ?? null },
    },
  };
}

export async function writeOwnCustomStatus(
  config: Configuration,
  value: UpdateUserCustomStatusRequest | null,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const api = new StatusApi(config);
  if (value) {
    const { emoji, text, duration = "", expiresAt } = value;
    if (
      !isMattermostEmojiName(emoji) ||
      typeof text !== "string" ||
      Array.from(text).length > 100 ||
      !statusDurations.some((item) => item === duration) ||
      (duration
        ? !(typeof expiresAt === "string" && Date.parse(expiresAt) > Date.now())
        : expiresAt !== undefined)
    )
      throw TypeError("Invalid own custom status.");
  }
  const receipt = value
    ? await api.updateUserCustomStatus(
        { userId: "me", updateUserCustomStatusRequest: value },
        { signal },
      )
    : await api.unsetUserCustomStatus({ userId: "me" }, { signal });
  signal?.throwIfAborted();
  if (receipt.status !== "OK")
    throw TypeError("Unexpected custom status confirmation.");
}
