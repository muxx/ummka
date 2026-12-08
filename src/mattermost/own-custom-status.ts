import {
  type Configuration,
  ResponseError,
  StatusApi,
  type UpdateUserCustomStatusRequest,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import {
  decodeCustomUserStatus,
  isStatusEmojiName,
} from "./custom-user-status.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";
import { readMutationRefusal } from "./mutation-error.ts";

export class StatusWriteRefusal extends ResponseError {
  readonly reason: "emoji" | "disabled" | "refused";
  constructor(response: Response, reason: "emoji" | "disabled" | "refused") {
    super(response, "Mattermost declined the custom status change.");
    this.reason = reason;
  }
}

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

async function releaseStatusError(error: unknown): Promise<never> {
  if (error instanceof ResponseError) await releaseErrorBody(error);
  throw error;
}

export async function readOwnCustomStatus(
  config: Configuration,
  userId: string,
  signal?: AbortSignal,
) {
  const user = await new UsersApi(config)
    .getUser({ userId: "me" }, { signal })
    .catch(releaseStatusError);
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
    const noExpiry =
      expiresAt === undefined ||
      (typeof expiresAt === "string" &&
        /^0001-01-01T00:00:00(?:\.0{1,9})?(?:Z|[+-]00:00)$/.test(expiresAt));
    if (
      typeof text !== "string" ||
      Array.from(text).length > 100 ||
      (emoji === "" ? !text.trim() : !isStatusEmojiName(emoji)) ||
      !statusDurations.some((item) => item === duration) ||
      (noExpiry
        ? duration !== ""
        : !(
            typeof expiresAt === "string" && Date.parse(expiresAt) > Date.now()
          ))
    )
      throw TypeError("Invalid own custom status.");
  }
  const receipt = await (value
    ? api.updateUserCustomStatus(
        { userId: "me", updateUserCustomStatusRequest: value },
        { signal },
      )
    : api.unsetUserCustomStatus({ userId: "me" }, { signal })
  ).catch(async (error: unknown) => {
    if (error instanceof ResponseError) {
      const { response } = error;
      const status = response.status;
      if (
        ((status >= 400 && status < 500 && status !== 401) || status === 501) &&
        response.headers.get("content-type")?.includes("application/json")
      ) {
        const refusal = await readMutationRefusal(response);
        if (refusal) {
          if (status === 501 && refusal.code === "api.custom_status.disabled")
            throw new StatusWriteRefusal(response, "disabled");
          if (
            status === 400 &&
            refusal.code ===
              "api.custom_status.set_custom_statuses.emoji_not_found"
          )
            throw new StatusWriteRefusal(response, "emoji");
          if (status < 500) throw new StatusWriteRefusal(response, "refused");
        }
      }
    }
    return releaseStatusError(error);
  });
  signal?.throwIfAborted();
  if (receipt.status !== "OK")
    throw TypeError("Unexpected custom status confirmation.");
}
