import type { ChannelProfile } from "../mattermost/channel-profiles.ts";
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import { workspaceFailure } from "./workspace-data.ts";

type ProfileReader = Pick<
  Awaited<ReturnType<typeof openAccountRestConnection>>,
  "lifetime" | "readSavedProfiles"
>;
const accounts = new WeakMap<
  ProfileReader,
  ReturnType<typeof createWarmAuthorProfiles>
>();

export function authorsFor(connection: ProfileReader) {
  let authors = accounts.get(connection);
  if (!authors) {
    authors = createWarmAuthorProfiles();
    accounts.set(connection, authors);
    if (connection.lifetime.aborted) authors.close();
    else
      connection.lifetime.addEventListener("abort", authors.close, {
        once: true,
      });
  }
  return authors;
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

// Two 60-post channel pages and two retained 120-reply thread windows.
const retainedProfiles = 384;
type Source = "saved" | "server" | "exact";
type Entry = {
  profile: ChannelProfile;
  source: Source;
  verifiedBy: WeakSet<object>;
};

function strictlyNewer(first: ChannelProfile, second: ChannelProfile) {
  return (
    first.updateAt !== null &&
    second.updateAt !== null &&
    first.updateAt > second.updateAt
  );
}

function withLatestObservedFields(row: ChannelProfile, other: ChannelProfile) {
  if (
    row.updateAt === null ||
    row.updateAt !== other.updateAt ||
    other.nameObservation === undefined ||
    BigInt(row.nameObservation ?? "0") >= BigInt(other.nameObservation)
  )
    return row;
  const { firstName, lastName, timeZone, botDescription, nameObservation } =
    other;
  return {
    ...row,
    firstName,
    lastName,
    timeZone,
    botDescription,
    nameObservation,
  };
}

function canReplaceWithSaved(
  prior: Entry | null | undefined,
  candidate: ChannelProfile | undefined,
  crossed: boolean | undefined,
) {
  // An exact signed profile also confirms which fields this account can see.
  if (prior?.source === "exact") return false;
  if (!candidate || !prior) return !crossed;
  if (strictlyNewer(candidate, prior.profile)) return true;
  return (
    !crossed &&
    prior.source !== "server" &&
    !strictlyNewer(prior.profile, candidate) &&
    !(candidate.updateAt === null && prior.profile.updateAt !== null)
  );
}

export function createWarmAuthorProfiles() {
  // Null records a server omission or refusal. A saved row cannot replace it.
  const rows = new Map<string, Entry | null>();
  const active = new Map<object, ReadonlySet<string>>();
  const listeners = new Set<() => void>();
  const reads = new Set<{
    saved: Map<string, boolean>;
    server: Set<string>;
    partial: Set<string>;
  }>();
  const profileObservers = new Set<{
    changed: (id: string, profile: ChannelProfile | null) => void;
    close: () => void;
  }>();
  let revision = 0;
  let closed = false;

  function changed() {
    revision++;
    for (const listener of listeners) listener();
  }

  function trim() {
    if (rows.size <= retainedProfiles) return false;
    const views = [...active.values()];
    const dormant = [...rows.keys()].filter(
      (id) => !views.some((ids) => ids.has(id)),
    );
    const excess = dormant.length - retainedProfiles;
    if (excess <= 0) return false;
    for (const id of dormant.slice(0, excess)) rows.delete(id);
    return true;
  }

  return {
    isClosed: () => closed,
    knows: (id: string) => rows.has(id),
    pin(owner: object, ids: readonly string[]) {
      if (closed) return;
      if (ids.length) active.set(owner, new Set(ids));
      else active.delete(owner);
      if (trim()) changed();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    observeConfirmedProfiles(observer: {
      changed: (id: string, profile: ChannelProfile | null) => void;
      close: () => void;
    }) {
      if (closed) observer.close();
      else profileObservers.add(observer);
    },
    select(ids: readonly string[]) {
      let seen = -1;
      let selected = new Map<string, ChannelProfile | null>();
      return () => {
        if (seen !== revision) {
          seen = revision;
          const next = new Map<string, ChannelProfile | null>();
          for (const id of ids) {
            const entry = closed ? null : rows.get(id);
            if (entry !== undefined) next.set(id, entry?.profile ?? null);
          }
          if (
            next.size !== selected.size ||
            [...next].some(([id, row]) => selected.get(id) !== row)
          )
            selected = next;
        }
        return selected;
      };
    },
    verified(id: string, receipt: object) {
      return rows.get(id)?.verifiedBy.has(receipt) === true;
    },
    begin(ids: readonly string[]) {
      const pending = {
        saved: new Map(ids.map((id) => [id, false])),
        server: new Set(ids),
        partial: new Set(ids),
      };
      if (!closed) reads.add(pending);
      return {
        publish(
          observed: Iterable<string>,
          profile: (id: string) => ChannelProfile | undefined,
          source: Source,
          receipt?: object,
        ) {
          if (!reads.has(pending)) return;
          const applied = new Map<
            string,
            {
              found: boolean;
              lane: "saved" | "server" | "partial";
            }
          >();
          let replaced = false;
          for (const id of observed) {
            const prior = rows.get(id);
            if (source === "saved" && prior === null) continue;
            const candidate = profile(id);
            const lane =
              source === "saved"
                ? "saved"
                : source === "server" && candidate?.updateAt === null
                  ? "partial"
                  : "server";
            // SQLite may have returned a partial result just before an exact
            // clear or refusal reached it. Do not republish that old projection.
            if (
              lane === "partial" &&
              (prior === null || prior?.source === "exact")
            ) {
              if (receipt && pending.partial.has(id))
                prior?.verifiedBy.add(receipt);
              continue;
            }
            if (
              !pending[lane].has(id) ||
              (source === "saved" &&
                !canReplaceWithSaved(prior, candidate, pending.saved.get(id)))
            ) {
              if (prior && candidate && prior.source !== "exact") {
                // Same-version observed fields follow the device's dispatch
                // order even when this particular view has a newer full row.
                const profile = withLatestObservedFields(
                  prior.profile,
                  candidate,
                );
                if (profile !== prior.profile) {
                  rows.set(id, { ...prior, profile });
                  replaced = true;
                }
              }
              continue;
            }
            let next: Entry | null | undefined;
            if (candidate) {
              const verifiedBy = prior?.verifiedBy ?? new WeakSet<object>();
              next =
                prior &&
                source !== "exact" &&
                strictlyNewer(prior.profile, candidate)
                  ? prior
                  : {
                      profile:
                        prior && source !== "exact"
                          ? withLatestObservedFields(candidate, prior.profile)
                          : candidate,
                      source,
                      verifiedBy,
                    };
              if (receipt) verifiedBy.add(receipt);
            } else if (lane === "server") next = null;
            rows.delete(id);
            if (next !== undefined) rows.set(id, next);
            if (
              lane !== "saved" &&
              next !== undefined &&
              (next === null || next !== prior)
            ) {
              for (const observer of profileObservers)
                observer.changed(id, next?.profile ?? null);
            }
            replaced ||= (next?.profile ?? next) !== (prior?.profile ?? prior);
            applied.set(id, { found: candidate !== undefined, lane });
          }
          // Positive observations leave older SQLite reads eligible to supply
          // a strictly newer version. Absence suppresses both sources.
          for (const earlier of reads) {
            if (earlier === pending) break;
            for (const [id, { found, lane }] of applied) {
              if (!found) earlier.saved.delete(id);
              else if (earlier.saved.has(id)) earlier.saved.set(id, true);
              // A versionless observation orders other partial projections,
              // but cannot consume an earlier full profile or refusal.
              if (lane === "server" || !found) earlier.server.delete(id);
              if (lane !== "saved" || !found) earlier.partial.delete(id);
            }
          }
          const evicted = trim();
          if (replaced || evicted) changed();
        },
        stop() {
          reads.delete(pending);
        },
      };
    },
    close() {
      if (closed) return;
      closed = true;
      reads.clear();
      rows.clear();
      active.clear();
      for (const observer of profileObservers) observer.close();
      profileObservers.clear();
      changed();
    },
  };
}
