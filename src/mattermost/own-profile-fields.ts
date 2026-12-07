import {
  type Configuration,
  type PatchUserRequest,
  type User,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import { channelProfile } from "./channel-profiles.ts";
import { isMattermostId } from "./model-fields.ts";

const writable = {
  firstName: true,
  lastName: true,
  nickname: true,
  position: true,
} satisfies Partial<Record<keyof PatchUserRequest, true>>;

export type OwnProfilePatch = Pick<PatchUserRequest, keyof typeof writable>;

export function observedOwnProfileFields(user: User) {
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  return {
    firstName: text(user.firstName),
    lastName: text(user.lastName),
    nickname: text(user.nickname),
    position: text(user.position),
  };
}

export async function patchOwnProfileFields(
  config: Configuration,
  userId: string,
  changes: OwnProfilePatch,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (
    !isMattermostId(userId) ||
    !changes ||
    typeof changes !== "object" ||
    Array.isArray(changes)
  )
    throw TypeError("Invalid Mattermost own profile update.");
  const patch: OwnProfilePatch = {};
  for (const [key, value] of Object.entries(changes)) {
    if (!Object.hasOwn(writable, key))
      throw TypeError("Invalid Mattermost own profile field.");
    if (value === undefined) continue;
    if (typeof value !== "string")
      throw TypeError("Invalid Mattermost own profile value.");
    patch[key as keyof OwnProfilePatch] = value;
  }
  if (Object.keys(patch).length === 0)
    throw TypeError("Empty Mattermost own profile update.");
  try {
    const response = await new UsersApi(config).patchUserRaw(
      { userId: "me", patchUserRequest: patch },
      { signal },
    );
    if (response.raw.status !== 200) {
      void response.raw.body?.cancel().catch(() => {});
      throw TypeError("Incomplete Mattermost own profile response.");
    }
    const user = await response.value();
    const profile = channelProfile(user);
    if (profile.id !== userId)
      throw TypeError("Unexpected Mattermost own profile identity.");
    return {
      id: profile.id,
      username: profile.username,
      updateAt: profile.updateAt ?? undefined,
      values: observedOwnProfileFields(user),
    };
  } finally {
    signal?.throwIfAborted();
  }
}
