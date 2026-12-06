import { isMattermostEmojiName } from "./model-fields.ts";

export type CustomUserStatus = Readonly<{
  emoji: string;
  text: string;
  expiresAt: number | null;
}>;

export type StatusPerson = {
  id: string;
  updateAt?: number | null;
  isBot?: boolean;
  deleteAt?: number | null;
  customStatus?: CustomUserStatus | null;
};

export function customUserStatus(value: unknown): CustomUserStatus | null {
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
  const name = isMattermostEmojiName(emoji) ? emoji : "";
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
  return { emoji: name || "speech_balloon", text: label, expiresAt };
}

export function profileCustomStatus(props: object | undefined) {
  return customUserStatus(
    props && typeof props === "object" && "customStatus" in props
      ? props.customStatus
      : undefined,
  );
}
