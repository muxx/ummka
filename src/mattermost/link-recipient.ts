import { ResponseError, type UsersApi } from "../../vendor/mattermost/index.js";
import { type ChannelProfile, channelProfile } from "./channel-profiles.ts";
import { isMattermostId } from "./model-fields.ts";
import type { SavedProfiles } from "./native-rest.ts";
import type { VisibleProfileQuery } from "./visible-profiles.ts";

export type ConversationRecipientTarget =
  | { kind: "user-id"; id: string }
  | { kind: "username"; name: string }
  | { kind: "email"; email: string };

type ObserveExactProfile = (
  id: string,
  read: () => Promise<ChannelProfile | null>,
) => Promise<ChannelProfile | null>;

export async function readConversationRecipient(
  users: UsersApi,
  target: ConversationRecipientTarget,
  readSaved: (query: VisibleProfileQuery) => Promise<SavedProfiles>,
  signal?: AbortSignal,
  observeExact?: ObserveExactProfile,
  includeCardDetails = false,
) {
  signal?.throwIfAborted();
  let lookup = target;
  if (target.kind === "user-id") {
    if (!isMattermostId(target.id)) throw TypeError("Invalid recipient ID.");
  } else if (target.kind === "username") {
    if (
      typeof target.name !== "string" ||
      !/^[a-z0-9._:-]{1,64}$/u.test(target.name) ||
      target.name === "." ||
      target.name === ".."
    )
      throw TypeError("Invalid recipient username.");
    const known = await readSaved({ ids: [], usernames: [target.name] });
    signal?.throwIfAborted();
    if (Object.hasOwn(known.usernames, target.name)) {
      const id = known.usernames[target.name];
      if (
        !isMattermostId(id) ||
        known.profiles[id]?.id !== id ||
        known.profiles[id]?.username !== target.name
      )
        throw TypeError("Invalid saved recipient identity.");
      lookup = { kind: "user-id", id };
    }
  } else if (
    target.kind !== "email" ||
    typeof target.email !== "string" ||
    !/^[^@]+@[^@]+$/u.test(target.email) ||
    new TextEncoder().encode(target.email).length > 128
  ) {
    throw TypeError("Invalid recipient email.");
  }

  async function read(lookup: ConversationRecipientTarget) {
    const options = { signal };
    try {
      const response =
        lookup.kind === "user-id"
          ? await users.getUserRaw({ userId: lookup.id }, options)
          : lookup.kind === "email"
            ? await users.getUserByEmailRaw({ email: lookup.email }, options)
            : await users.getUserByUsernameRaw(
                { username: lookup.name },
                options,
              );
      if (response.raw.status !== 200) {
        void response.raw.body?.cancel().catch(() => {});
        throw TypeError("Incomplete Mattermost recipient response.");
      }
      const user = await response.value();
      signal?.throwIfAborted();
      const profile: ChannelProfile = channelProfile(user);
      if (includeCardDetails && !profile.isBot) {
        profile.cardDetails = {
          ...(user.email?.trim() && { email: user.email.trim() }),
          systemAdmin: user.roles?.split(" ").includes("system_admin") === true,
          showLastActive: !(
            user.props &&
            "show_last_active" in user.props &&
            user.props.show_last_active === "false"
          ),
        };
      }
      if (
        (lookup.kind === "user-id" && profile.id !== lookup.id) ||
        (lookup.kind === "username" && profile.username !== lookup.name) ||
        (target.kind === "email" && user.email !== target.email)
      )
        throw TypeError("Unexpected Mattermost recipient identity.");
      return profile;
    } catch (error) {
      signal?.throwIfAborted();
      if (
        !(error instanceof ResponseError) ||
        (error.response.status !== 403 && error.response.status !== 404)
      )
        throw error;
      void error.response.body?.cancel().catch(() => {});
      return null;
    }
  }

  const profile =
    lookup.kind === "user-id" && observeExact
      ? await observeExact(lookup.id, () => read(lookup))
      : await read(lookup);
  if (target.kind === "username" && profile && profile.username !== target.name)
    throw TypeError("Unexpected Mattermost recipient identity.");
  return profile;
}
