import {
  type Configuration,
  ResponseError,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import { type ChannelProfile, channelProfile } from "./channel-profiles.ts";
import { isMattermostId } from "./model-fields.ts";

export type VisibleProfileQuery = {
  ids: readonly string[];
  usernames: readonly string[];
};

export class ForbiddenProfileBatch extends ResponseError {
  readonly ids: readonly string[];
  readonly usernames: readonly string[];

  constructor(
    error: ResponseError,
    ids: readonly string[],
    usernames: readonly string[] = [],
  ) {
    super(error.response, error.message);
    this.ids = ids;
    this.usernames = usernames;
  }
}

// Same batch size as the official client's missing-profile reader.
const batchSize = 100;

type ReadProfileBatch = (
  ids: readonly string[],
  fetchProfiles: () => Promise<ChannelProfile[]>,
) => Promise<ChannelProfile[]>;

export async function loadVisibleProfiles(
  config: Configuration,
  query: VisibleProfileQuery,
  signal?: AbortSignal,
  readBatch: ReadProfileBatch = (_ids, fetchProfiles) => fetchProfiles(),
): Promise<ChannelProfile[]> {
  signal?.throwIfAborted();
  const ids = [...new Set(query.ids)];
  const usernames = new Set(query.usernames);
  if (
    !ids.every(isMattermostId) ||
    [...usernames].some((name) => typeof name !== "string" || !name.trim())
  )
    throw new TypeError("Invalid requested profile identity.");

  const users = new UsersApi(config);
  const profiles = new Map<string, ChannelProfile>();
  async function read(keys: string[], kind: "id" | "username") {
    for (let index = 0; index < keys.length; index += batchSize) {
      signal?.throwIfAborted();
      const batch = keys.slice(index, index + batchSize);
      const ids = kind === "id" ? batch : [];
      const observed = await readBatch(ids, async () => {
        const request = { requestBody: batch };
        const response = await (kind === "id"
          ? users.getUsersByIdsRaw(request, { signal })
          : users.getUsersByUsernamesRaw(request, { signal })
        ).catch((error: unknown) => {
          if (error instanceof ResponseError && error.response.status === 403)
            throw new ForbiddenProfileBatch(
              error,
              ids,
              kind === "username" ? batch : [],
            );
          throw error;
        });
        if (response.raw.status !== 200) {
          void response.raw.body?.cancel().catch(() => {});
          throw TypeError("Incomplete Mattermost profile batch.");
        }
        const rows = await response.value();
        signal?.throwIfAborted();
        const expected = new Set(batch);
        const received = new Set<string>();
        return rows.map((row) => {
          const profile = channelProfile(row);
          if (!expected.delete(profile[kind]) || received.has(profile.id))
            throw new TypeError("Unexpected identity in the profile response.");
          received.add(profile.id);
          if (kind === "id") usernames.delete(profile.username);
          return profile;
        });
      });
      for (const profile of observed) {
        const previous = profiles.get(profile.id);
        if (!previous || (profile.updateAt ?? 0) >= (previous.updateAt ?? 0))
          profiles.set(profile.id, profile);
      }
    }
  }
  try {
    await read(ids, "id");
    await read([...usernames], "username");
    signal?.throwIfAborted();
    return [...profiles.values()];
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  }
}
