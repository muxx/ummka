import longStandardNames from "../../vendor/emoji/long-names.json" with {
  type: "json",
};
import { isMattermostEmojiName, isMattermostTime } from "./model-fields.ts";

export function isStatusEmojiName(value: unknown): value is string {
  return (
    isMattermostEmojiName(value) ||
    (typeof value === "string" && longStandardNames.includes(value))
  );
}

export type CustomUserStatus = Readonly<{
  emoji: string;
  text: string;
  expiresAt: number | null;
}>;

export type CustomUserStatusObservation = Readonly<{
  updateAt: number;
  status: CustomUserStatus | null;
}>;

export type StatusPerson = {
  id: string;
  isBot?: boolean;
  deleteAt?: number | null;
  customStatus?: CustomUserStatusObservation;
};

export function decodeCustomUserStatus(value: unknown) {
  // User.props is a string map in the Mattermost server model.
  if (typeof value !== "string") return null;
  let fields: unknown;
  try {
    fields = JSON.parse(value);
  } catch {
    return null;
  }
  if (!fields || typeof fields !== "object") return null;
  const { emoji, text, duration, expires_at } = fields as Record<
    string,
    unknown
  >;
  const label = typeof text === "string" && text.trim() ? text : "";
  const name = isStatusEmojiName(emoji) ? emoji : "";
  if (!name && !label) return null;
  if (duration !== undefined && typeof duration !== "string") return null;
  const finite =
    Boolean(duration) ||
    (typeof expires_at === "string" &&
      expires_at !== "" &&
      !expires_at.startsWith("0001-01-01"));
  const expiresAt =
    finite && typeof expires_at === "string" ? Date.parse(expires_at) : null;
  if (finite && (expiresAt === null || !Number.isFinite(expiresAt)))
    return null;
  return {
    status: { emoji: name || "speech_balloon", text: label, expiresAt },
    duration: typeof duration === "string" ? duration : "",
  };
}

export function customUserStatus(value: unknown): CustomUserStatus | null {
  return decodeCustomUserStatus(value)?.status ?? null;
}

export function profileCustomStatus(
  props: object | undefined,
  updateAt: number | undefined,
): CustomUserStatusObservation | undefined {
  if (props && typeof props === "object" && "customStatus" in props) {
    return {
      updateAt: isMattermostTime(updateAt, 0) ? updateAt : 0,
      status: customUserStatus(props.customStatus),
    };
  }
}
