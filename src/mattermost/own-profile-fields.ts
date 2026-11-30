import {
  type Configuration,
  type PatchUserRequest,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import { channelProfile } from "./channel-profiles.ts";
import { isMattermostId } from "./model-fields.ts";

const writable = {
  firstName: true,
  lastName: true,
  nickname: true,
  position: true,
} satisfies Record<keyof PatchUserRequest, true>;

export async function patchOwnProfileFields(
  config: Configuration,
  userId: string,
  changes: PatchUserRequest,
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
  const patch: PatchUserRequest = {};
  for (const [key, value] of Object.entries(changes)) {
    if (!Object.hasOwn(writable, key))
      throw TypeError("Invalid Mattermost own profile field.");
    if (value === undefined) continue;
    if (typeof value !== "string")
      throw TypeError("Invalid Mattermost own profile value.");
    patch[key as keyof PatchUserRequest] = value;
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
    const profile = channelProfile(await response.value());
    if (profile.id !== userId)
      throw TypeError("Unexpected Mattermost own profile identity.");
    return profile;
  } finally {
    signal?.throwIfAborted();
  }
}
