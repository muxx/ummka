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
  cachedThrough?: number;
  checkLonger?: (signal: AbortSignal) => Promise<boolean>;
  stillCurrent?: () => boolean;
  expired?: () => boolean;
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
): MentionConfirmation {
  const authors = authorsFor(account);
  const longer = requestedMentionNames([handle]).filter(
    (name) => name.length > username.length,
  );
  const needsCheck = (name: string) =>
    authors.needsMentionConfirmation(name, null);
  const cachedThrough =
    !longer.some(needsCheck) && !authors.needsMentionConfirmation(username, id)
      ? authors.mentionGap()
      : undefined;
  const sameOwner = () => !authors.mentionConflicts(username, id);
  if (!longer.length)
    return { username, cachedThrough, stillCurrent: sameOwner };
  const owners = authors.selectMentionOwners(new Set(longer));
  // A signed negative result can authorize this visit before the live
  // reader starts. Other panes still need the account's shared evidence.
  const local = new Map<string, { order: number; ownership: bigint }>();
  const eligible = (name: string) =>
    authors.currentMentionCheck(name, null) &&
    (cachedThrough === authors.mentionGap() ||
      owners().get(name)?.omitted ||
      authors.acceptsOmission(name, local.get(name)));
  const stillCurrent = () => sameOwner() && longer.every(eligible);
  return {
    username,
    cachedThrough,
    stillCurrent,
    // Age calls for a background renewal. Only a conflicting observation
    // should make a previously confirmed profile unavailable.
    expired: () => stillCurrent() && longer.some(needsCheck),
    async checkLonger(signal) {
      const due = longer.filter(
        (name) => !eligible(name) || !authors.freshMention(name),
      );
      if (!due.length) return true;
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
                  (name) => before.get(name)?.ownershipRevision ?? 0n,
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
        for (const name of due) {
          if (matches.get(name) !== null) return false;
          local.set(name, {
            order: read.order,
            ownership: before.get(name)?.ownershipRevision ?? 0n,
          });
        }
        return stillCurrent();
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
