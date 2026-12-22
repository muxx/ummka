import type { SavedProfiles } from "../mattermost/native-rest.ts";
import { requestedMentionNames } from "./published-mentions.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { authorsFor } from "./warm-author-profiles.ts";
import { workspaceFailure } from "./workspace-data.ts";

type Account = Pick<
  WorkspaceConnection,
  "lifetime" | "readSavedProfiles" | "refreshSavedProfiles"
>;
export type MentionConfirmation = {
  username: string;
  checkLonger?: (signal: AbortSignal) => Promise<boolean>;
  stillCurrent?: () => boolean;
};

export async function rememberSavedMentions(
  connection: Account,
  names: string[],
  order: number,
  batch: ReadonlyMap<string, string | null>,
  signal: AbortSignal,
) {
  const authors = authorsFor(connection);
  let rows: SavedProfiles;
  try {
    rows = await connection.readSavedProfiles({
      ids: [],
      usernames: names,
    });
  } catch (error) {
    signal.throwIfAborted();
    if (workspaceFailure(error, "network") === "storage") return;
    throw error;
  }
  if (signal.aborted) return;
  for (const name of names) {
    const id = rows.usernames[name];
    const profile = rows.profiles[id];
    if (profile?.username === name && !profile.deleteAt)
      authors.rememberMention(
        name,
        order,
        profile,
        batch.get(name) === id,
        rows.ownershipRevision,
      );
  }
}

// Looking up @vera by ID cannot rule out a new owner of the longer “@vera.”
export function mentionConfirmation(
  account: Account,
  handle: string,
  username: string,
  id: string,
): MentionConfirmation | undefined {
  const authors = authorsFor(account);
  const longer = requestedMentionNames([handle]).filter(
    (name) => name.length > username.length,
  );
  const needsCheck = (name: string) =>
    authors.needsMentionConfirmation(name, null);
  if (
    !longer.some(needsCheck) &&
    !authors.needsMentionConfirmation(username, id)
  )
    return;
  if (!longer.length) return { username };
  const owners = authors.selectMentionOwners(new Set(longer));
  const stillCurrent = () =>
    longer.every((name) => owners().get(name)?.omitted && !needsCheck(name));
  return {
    username,
    stillCurrent,
    async checkLonger(signal) {
      const due = longer.filter(needsCheck);
      if (!due.length) return stillCurrent();
      const read = authors.begin([]);
      const before = owners();
      try {
        const matches = new Map<string, string | null>();
        await account.refreshSavedProfiles(
          { ids: [], usernames: due },
          signal,
          () => ({
            refused(names) {
              if (!signal.aborted)
                for (const name of names)
                  authors.rememberMention(name, read.order);
            },
            matched(batch) {
              if (
                signal.aborted ||
                !read.observeMentionLookup(
                  batch,
                  read.order,
                  (name) => before.get(name)?.ownershipRevision,
                )
              )
                return;
              for (const [name, owner] of batch) matches.set(name, owner);
            },
          }),
        );
        signal.throwIfAborted();
        const claimed = due.filter((name) => matches.get(name) != null);
        if (claimed.length) {
          await rememberSavedMentions(
            account,
            claimed,
            read.order,
            matches,
            signal,
          );
          return false;
        }
        return (
          due.every((name) => matches.get(name) === null) && stillCurrent()
        );
      } catch (error) {
        // A refusal applies only to the longer spellings, not the shorter ID.
        if (workspaceFailure(error, "network") === "forbidden") return false;
        throw error;
      } finally {
        read.stop();
      }
    },
  };
}
