import { accountProfilesFor } from "../mattermost/account-profile-observations.ts";
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import { workspaceFailure } from "./workspace-data.ts";

export { createWarmAuthorProfiles } from "../mattermost/account-profile-observations.ts";

type ProfileReader = Pick<
  Awaited<ReturnType<typeof openAccountRestConnection>>,
  "lifetime" | "readSavedProfiles"
>;

export function authorsFor(connection: ProfileReader) {
  return accountProfilesFor(connection.lifetime);
}

export function prepareSavedAuthors(
  connection: ProfileReader,
  visibleAuthors: () => readonly string[],
  signal: AbortSignal,
) {
  const authors = authorsFor(connection);
  signal.throwIfAborted();
  if (authors.isClosed()) throw "session_unavailable";
  const ids = visibleAuthors().filter((id) => !authors.knows(id));
  if (!ids.length) return;
  const read = authors.begin(ids);
  const pending = new Set(ids);
  signal.addEventListener("abort", read.stop, { once: true });
  return (async () => {
    try {
      const saved = await connection.readSavedProfiles({ ids, usernames: [] });
      signal.throwIfAborted();
      if (authors.isClosed()) throw "session_unavailable";
      read.publish(
        visibleAuthors().filter((id) => pending.has(id)),
        (id) => saved.profiles[id],
        "saved",
      );
    } catch (error) {
      signal.throwIfAborted();
      if (workspaceFailure(error, "storage") !== "storage") throw error;
    } finally {
      signal.removeEventListener("abort", read.stop);
      read.stop();
    }
  })();
}
