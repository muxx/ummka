import type { User } from "../../vendor/mattermost/index.js";

type MentionKey = { key: string; caseSensitive?: boolean };

export const channelMentionKeys: ReadonlySet<string> = new Set([
  "@channel",
  "@all",
  "@here",
]);

/** Projects the signed profile and already-confirmed groups of one recipient. */
export function receiverMentionKeys(
  profile: Pick<User, "username" | "firstName" | "notifyProps">,
  groupNames: readonly string[],
) {
  const { username, firstName, notifyProps } = profile;
  if (!notifyProps || typeof username !== "string" || !username)
    throw new TypeError("Missing signed mention profile.");

  const usernameKey = `@${username}`;
  const channelMentions = notifyProps.channel === "true";
  const keys: MentionKey[] = notifyProps.mentionKeys
    ? notifyProps.mentionKeys.split(",").map((key) => ({ key }))
    : [];
  if (notifyProps.firstName === "true" && firstName)
    keys.push({ key: firstName, caseSensitive: true });
  if (channelMentions) {
    for (const key of channelMentionKeys) keys.push({ key });
  }
  if (!keys.some(({ key }) => key === usernameKey))
    keys.push({ key: usernameKey });
  for (const name of groupNames) keys.push({ key: `@${name}` });

  return { usernameKey, channelMentions, keys };
}
