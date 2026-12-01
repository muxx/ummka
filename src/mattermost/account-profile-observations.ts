import type { PatchUserRequest } from "../../vendor/mattermost/index.js";
import type { ChannelProfile } from "./channel-profiles.ts";
import { isMattermostTime } from "./model-fields.ts";

const accounts = new WeakMap<
  AbortSignal,
  ReturnType<typeof createWarmAuthorProfiles>
>();

export function accountProfilesFor(lifetime: AbortSignal) {
  let authors = accounts.get(lifetime);
  if (!authors) {
    authors = createWarmAuthorProfiles();
    accounts.set(lifetime, authors);
    if (lifetime.aborted) authors.close();
    else lifetime.addEventListener("abort", authors.close, { once: true });
  }
  return authors;
}

type OwnProfileEdit = {
  updateAt?: number;
  values: Record<keyof PatchUserRequest, string | null>;
};

export function confirmOwnProfileEdit(
  lifetime: AbortSignal,
  id: string,
  edit: OwnProfileEdit,
) {
  if (!lifetime.aborted) accountProfilesFor(lifetime).confirmOwnEdit(id, edit);
}

// Two 60-post channel pages and two retained 120-reply thread windows.
const retainedProfiles = 384;
type Source = "saved" | "server" | "exact";
export type ProfileVisibility = {
  grantedThrough: string;
  deniedThrough: string;
};

type Entry = {
  profile: ChannelProfile;
  source: Source;
  verifiedBy: WeakSet<object>;
  ownFieldsConfirmed?: true;
  grantedThrough: bigint;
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

function eligibleProfiles(ids: readonly string[] | null) {
  const entries = new Set(ids);
  if (ids !== null) return entries;
  // A username request learns its positive IDs on return. Earlier requests
  // must still lose to overlapping confirmed observations for those IDs.
  return {
    has: (id: string) => !entries.has(id),
    delete: (id: string) => entries.add(id),
  };
}

export function createWarmAuthorProfiles() {
  // Null records a server omission or refusal. A saved row cannot replace it.
  const rows = new Map<string, Entry | null>();
  const active = new Map<object, ReadonlySet<string>>();
  const listeners = new Set<() => void>();
  const reads = new Set<{
    saved: Map<string, boolean>;
    server: ReturnType<typeof eligibleProfiles>;
    partial: ReturnType<typeof eligibleProfiles>;
    visible: ReturnType<typeof eligibleProfiles>;
    deniedThrough: Map<string, bigint>;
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
    isDenied: (id: string) => closed || rows.get(id) === null,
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
    confirmed(id: string) {
      const entry = rows.get(id);
      return entry && entry.source !== "saved" ? entry.profile : null;
    },
    verified(id: string, receipt: object) {
      return rows.get(id)?.verifiedBy.has(receipt) === true;
    },
    confirmOwnEdit(id: string, { updateAt, values }: OwnProfileEdit) {
      const prior = rows.get(id);
      if (
        !prior ||
        !isMattermostTime(updateAt, 1) ||
        Object.values(values).every((value) => value === null)
      )
        return;
      const profile = prior.profile;
      if (profile.deleteAt || (profile.updateAt ?? 0) > updateAt) return;
      // A receipt confirms the edited fields, leaving pending visibility checks live.
      rows.set(id, {
        ...prior,
        ownFieldsConfirmed: true,
        profile: {
          ...profile,
          updateAt,
          firstName: values.firstName ?? profile.firstName,
          lastName: values.lastName ?? profile.lastName,
          nickname: values.nickname ?? profile.nickname,
          position: values.position ?? profile.position,
        },
      });
      changed();
    },
    begin(ids: readonly string[] | null) {
      const pending = {
        saved: new Map(ids?.map((id) => [id, false])),
        server: eligibleProfiles(ids),
        partial: eligibleProfiles(ids),
        visible: eligibleProfiles(ids),
        deniedThrough: new Map<string, bigint>(),
      };
      const granted = new Map<string, bigint>();
      if (!closed) reads.add(pending);
      return {
        observeVisibility(
          visibility: Readonly<Record<string, ProfileVisibility>>,
        ) {
          if (!reads.has(pending)) return;
          for (const [id, observation] of Object.entries(visibility)) {
            granted.set(id, BigInt(observation.grantedThrough));
            const order = BigInt(observation.deniedThrough);
            if (!order) continue;
            for (const active of reads) {
              if (
                active.visible.has(id) &&
                order > (active.deniedThrough.get(id) ?? 0n)
              )
                active.deniedThrough.set(id, order);
            }
          }
        },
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
            const denial = pending.deniedThrough.get(id);
            const committedGrant = granted.get(id);
            const grant =
              committedGrant ?? BigInt(candidate?.nameObservation ?? "0");
            if (denial !== undefined && candidate && grant <= denial) continue;
            if (
              denial !== undefined &&
              !candidate &&
              (source === "exact" || committedGrant !== undefined) &&
              prior &&
              prior.grantedThrough > denial
            )
              continue;
            // A calling pane can attach its receipt to the result that the
            // account has already published, without publishing it again.
            if (receipt && candidate && prior?.profile === candidate)
              prior.verifiedBy.add(receipt);
            const lane =
              source === "saved"
                ? "saved"
                : candidate?.updateAt === null
                  ? "partial"
                  : "server";
            // SQLite may have returned this partial result just before a
            // complete signed observation cleared the description or access.
            if (
              lane === "partial" &&
              (prior === null ||
                (prior &&
                  (prior.source !== "saved" || prior.ownFieldsConfirmed) &&
                  prior.profile.updateAt !== null))
            ) {
              if (receipt && pending.partial.has(id))
                prior?.verifiedBy.add(receipt);
              continue;
            }
            // An earlier complete request can contain a newer server revision.
            // A confirmed denial ends that permission even if a later read restores it.
            const newerSignedRevision =
              lane === "server" &&
              prior &&
              candidate &&
              pending.visible.has(id) &&
              strictlyNewer(candidate, prior.profile);
            if (
              (!pending[lane].has(id) && !newerSignedRevision) ||
              (source === "saved" &&
                !canReplaceWithSaved(prior, candidate, pending.saved.get(id)))
            ) {
              if (
                prior &&
                candidate &&
                prior.source !== "exact" &&
                pending.visible.has(id)
              ) {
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
              const grantedThrough =
                prior && prior.grantedThrough > grant
                  ? prior.grantedThrough
                  : grant;
              next =
                prior &&
                (source !== "exact" ||
                  prior.source !== "saved" ||
                  prior.ownFieldsConfirmed) &&
                strictlyNewer(prior.profile, candidate)
                  ? prior
                  : {
                      profile:
                        prior && source !== "exact"
                          ? withLatestObservedFields(candidate, prior.profile)
                          : candidate,
                      source,
                      verifiedBy,
                      grantedThrough,
                    };
              if (next === prior && prior.grantedThrough !== grantedThrough)
                prior.grantedThrough = grantedThrough;
              if (receipt) verifiedBy.add(receipt);
            } else if (lane === "server") next = null;
            rows.delete(id);
            if (next !== undefined) rows.set(id, next);
            if (lane !== "saved" && next !== undefined && next !== prior) {
              for (const observer of profileObservers)
                observer.changed(id, next?.profile ?? null);
            }
            replaced ||= (next?.profile ?? next) !== (prior?.profile ?? prior);
            applied.set(id, { found: candidate !== undefined, lane });
          }
          // Positive observations leave earlier reads eligible to supply a
          // strictly newer version. A confirmed absence ends that eligibility.
          for (const earlier of reads) {
            if (earlier === pending) break;
            for (const [id, { found, lane }] of applied) {
              if (!found) {
                earlier.saved.delete(id);
                earlier.visible.delete(id);
              } else if (earlier.saved.has(id)) earlier.saved.set(id, true);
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
