import {
  type Configuration,
  FetchError,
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

class InvalidUsernameResponse extends Error {}

export type ObserveProfileAliases = () => {
  matched(aliases: ReadonlyMap<string, string | null>): void;
  refused(names: readonly string[]): void;
  beforeNextChunk?(aliases: ReadonlyMap<string, string | null>): Promise<void>;
};

// Same batch size as the official client's missing-profile reader.
const batchSize = 100;

export function visibleProfileBatches(keys: readonly string[]) {
  const batches: string[][] = [];
  for (let index = 0; index < keys.length; index += batchSize)
    batches.push(keys.slice(index, index + batchSize));
  return batches;
}

type ReadProfileBatch = (
  ids: readonly string[],
  fetchProfiles: () => Promise<ChannelProfile[]>,
) => Promise<ChannelProfile[]>;

export async function loadVisibleProfiles(
  config: Configuration,
  query: VisibleProfileQuery,
  signal?: AbortSignal,
  readBatch: ReadProfileBatch = (_ids, fetchProfiles) => fetchProfiles(),
  observeAliases?: ObserveProfileAliases,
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
  async function readChunk(
    batch: string[],
    kind: "id" | "username",
    more: boolean,
  ) {
    const ids = kind === "id" ? batch : [];
    const receivedAliases = new Map<string, string>();
    let observation: ReturnType<ObserveProfileAliases> | undefined;
    const observed = await readBatch(ids, async () => {
      observation = observeAliases?.();
      const request = { requestBody: batch };
      const response = await (kind === "id"
        ? users.getUsersByIdsRaw(request, { signal })
        : users.getUsersByUsernamesRaw(request, { signal })
      ).catch((error: unknown) => {
        if (error instanceof ResponseError && error.response.status === 403) {
          if (kind === "username" && !signal?.aborted)
            observation?.refused(batch);
          throw new ForbiddenProfileBatch(
            error,
            ids,
            kind === "username" ? batch : [],
          );
        }
        throw error;
      });
      try {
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
          receivedAliases.set(profile.username, profile.id);
          return profile;
        });
      } catch (error) {
        signal?.throwIfAborted();
        if (kind === "username" && error instanceof Error)
          throw new InvalidUsernameResponse(error.message, { cause: error });
        throw error;
      }
    });
    signal?.throwIfAborted();
    const committed = new Map(
      observed.map(({ id, username }) => [username, id]),
    );
    const aliases = new Map<string, string | null>();
    // A newer SQLite observation may have superseded a signed name. It is
    // neither a confirmation of the older identity nor a server omission.
    for (const [name, id] of receivedAliases) {
      if (committed.get(name) !== id || !usernames.has(name)) continue;
      usernames.delete(name);
      aliases.set(name, id);
    }
    if (kind === "username") {
      for (const name of batch)
        if (!receivedAliases.has(name)) aliases.set(name, null);
    }
    if (aliases.size && observation) {
      observation.matched(aliases);
      if (more) await observation.beforeNextChunk?.(aliases);
    }
    for (const profile of observed) {
      const previous = profiles.get(profile.id);
      if (!previous || profile.updateAt !== null || previous.updateAt === null)
        profiles.set(profile.id, profile);
    }
  }
  async function read(keys: string[], kind: "id" | "username") {
    let failure: Error | "history_storage_unavailable" | undefined;
    const refused: string[] = [];
    const batches = visibleProfileBatches(keys);
    for (const [index, batch] of batches.entries()) {
      signal?.throwIfAborted();
      try {
        await readChunk(
          batch,
          kind,
          index + 1 < batches.length || (kind === "id" && usernames.size > 0),
        );
      } catch (error) {
        signal?.throwIfAborted();
        if (kind !== "username") throw error;
        if (
          error instanceof InvalidUsernameResponse &&
          error.cause instanceof Error
        ) {
          failure ??= error.cause;
          continue;
        }
        if (
          error === "history_storage_unavailable" ||
          (error instanceof TypeError && error.cause === "network") ||
          (error instanceof FetchError &&
            error.cause instanceof TypeError &&
            (error.cause.cause === undefined ||
              error.cause.cause === "network"))
        ) {
          failure ??= error;
          continue;
        }
        if (!(error instanceof ResponseError) || error.response.status === 401)
          throw error;
        if (error instanceof ForbiddenProfileBatch) {
          refused.push(...error.usernames);
          failure = error;
        } else {
          failure ??= error;
        }
        void error.response.body?.cancel().catch(() => {});
      }
    }
    if (failure instanceof ForbiddenProfileBatch)
      throw new ForbiddenProfileBatch(failure, [], refused);
    if (failure) throw failure;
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
