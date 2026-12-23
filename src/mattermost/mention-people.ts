import {
  type User,
  UserAutocompleteFromJSON,
  type UsersApi,
} from "../../vendor/mattermost/index.js";
import {
  profileDeletionTime,
  profileNames,
  profilePictureVersion,
  profileUpdateTime,
} from "./channel-profiles.ts";

import {
  type CustomUserStatusObservation,
  profileCustomStatus,
} from "./custom-user-status.ts";

const limit = 25;

export type MentionPerson = ReturnType<typeof profileNames> & {
  deleteAt?: number;
  updateAt?: number;
  lastPictureUpdate?: number;
  customStatus?: CustomUserStatusObservation;
};

function mentionPerson(user: User): MentionPerson {
  if (!user) throw new TypeError("Invalid Mattermost mention profile.");
  const person = profileNames(user);
  if (!/^[a-z0-9._:-]{1,64}$/u.test(person.username))
    throw new TypeError("Invalid Mattermost mention username.");
  // The picture version lets the shared avatar cache reuse a permitted image.
  const deleteAt = profileDeletionTime(user);
  const updateAt = profileUpdateTime(user);
  const lastPictureUpdate = profilePictureVersion(user);
  const customStatus =
    user.isBot || user.deleteAt
      ? undefined
      : profileCustomStatus(user.props, user.updateAt);
  return {
    ...person,
    ...(deleteAt !== null && { deleteAt }),
    ...(deleteAt !== null && updateAt !== null && { updateAt }),
    ...(lastPictureUpdate !== null && { lastPictureUpdate }),
    ...(customStatus !== undefined && { customStatus }),
  };
}

export async function readMentionPeople(
  api: UsersApi,
  teamId: string,
  channelId: string | undefined,
  prefix: string,
  signal: AbortSignal,
) {
  if (typeof prefix !== "string")
    throw new TypeError("Invalid Mattermost mention prefix.");
  let body: unknown;
  try {
    const response = await api.autocompleteUsersRaw(
      {
        inTeam: teamId,
        ...(channelId && { inChannel: channelId }),
        name: prefix,
        limit,
      },
      { signal },
    );
    if (response.raw.status !== 200) {
      void response.raw.body?.cancel().catch(() => {});
      throw new TypeError("Incomplete Mattermost mention response.");
    }
    body = await response.raw.json();
  } finally {
    // Fetch and response readers can report different errors for the same abort.
    signal.throwIfAborted();
  }
  if (
    !body ||
    typeof body !== "object" ||
    !("users" in body) ||
    !Array.isArray(body.users) ||
    body.users.length > limit ||
    ("out_of_channel" in body &&
      (!Array.isArray(body.out_of_channel) ||
        body.out_of_channel.length > limit))
  )
    throw new TypeError("Invalid Mattermost mention response.");
  const { users, outOfChannel } = UserAutocompleteFromJSON(body);
  return {
    users: users.map(mentionPerson),
    outOfChannel: (outOfChannel ?? []).map(mentionPerson),
  };
}
