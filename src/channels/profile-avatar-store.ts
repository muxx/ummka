import { ResponseError } from "../../vendor/mattermost/index.js";
import { mountedStatusIdsFor } from "../mattermost/account-profile-observations.ts";
import type { ChannelProfile } from "../mattermost/channel-profiles.ts";
import {
  isMattermostId,
  isMattermostTime,
} from "../mattermost/model-fields.ts";
import { reconcileReadScopes } from "../mattermost/read-reconciliation.ts";
import { visibleProfileBatches } from "../mattermost/visible-profiles.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { authorsFor } from "./warm-author-profiles.ts";
import { workspaceFailure } from "./workspace-data.ts";

export type ProfileAvatarIdentity = Pick<
  ChannelProfile,
  "id" | "lastPictureUpdate" | "nameObservation"
> &
  Partial<Pick<ChannelProfile, "customStatus" | "isBot" | "deleteAt">>;
export type ProfileAvatarAccount = Pick<
  WorkspaceConnection,
  "lifetime" | "prepareProfileImage"
>;

export type ProfileAvatarConnection = ProfileAvatarAccount &
  Pick<WorkspaceConnection, "readSavedProfiles">;

type PreparedAvatar = {
  url: string;
  weight: number;
  release: () => void;
};
type Entry = {
  id: string;
  version: number;
  listeners: Set<() => void>;
  visible: number;
  denied: boolean;
  restoredAfter?: bigint;
  profileOrder?: bigint;
  attempted: boolean;
  request?: AbortController;
  image?: PreparedAvatar;
};

const maxRequests = 4;
const maxRetainedEntries = 96;
const maxRetainedBytes = 12 * 1024 * 1024;

function pictureVersion(identity: ProfileAvatarIdentity) {
  const { id, lastPictureUpdate } = identity;
  if (!isMattermostId(id)) throw TypeError("Invalid profile avatar ID.");
  if (lastPictureUpdate === null) return 0;
  if (!isMattermostTime(lastPictureUpdate, Number.MIN_SAFE_INTEGER))
    throw TypeError("Invalid profile avatar version.");
  return lastPictureUpdate;
}

function newer(next: number, prior: number) {
  const time = Math.abs(next) - Math.abs(prior);
  return time > 0 || (time === 0 && next < prior);
}

export function createProfileAvatarStore(account: ProfileAvatarAccount) {
  const entries = new Map<string, Entry>();
  const queued = new Set<Entry>();
  let active = 0;
  let retainedBytes = 0;
  let retainedImages = 0;
  let unwatched = 0;
  let online = false;
  let closed = account.lifetime.aborted;

  function changed(entry: Entry) {
    for (const listener of entry.listeners) listener();
  }

  function drop(entry: Entry) {
    queued.delete(entry);
    const request = entry.request;
    entry.request = undefined;
    request?.abort();
    const image = entry.image;
    entry.image = undefined;
    if (image) {
      retainedImages--;
      retainedBytes -= image.weight;
      image.release();
    }
  }

  function prune() {
    const tooManyImages = () =>
      retainedImages > maxRetainedEntries || retainedBytes > maxRetainedBytes;
    for (const [id, entry] of entries) {
      if (unwatched <= maxRetainedEntries && !tooManyImages()) break;
      if (entry.visible) continue;
      if (!entry.listeners.size && unwatched > maxRetainedEntries) {
        entries.delete(id);
        unwatched--;
      } else if (!entry.image || !tooManyImages()) continue;
      const hadImage = entry.image !== undefined;
      drop(entry);
      entry.attempted = false;
      if (hadImage) changed(entry);
    }
  }

  function queue(entry: Entry) {
    if (
      entry.visible &&
      entry.version > 0 &&
      !entry.denied &&
      !entry.image &&
      !entry.attempted
    ) {
      queued.add(entry);
      pump();
    }
  }

  async function load(entry: Entry, request: AbortController) {
    const { signal } = request;
    try {
      const image = await account.prepareProfileImage(
        { id: entry.id, lastPictureUpdate: entry.version },
        signal,
      );
      if (signal.aborted) image.release();
      else {
        entry.image = image;
        retainedImages++;
        retainedBytes += image.weight;
        changed(entry);
        prune();
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ResponseError) {
        const status = error.response.status;
        if (status === 401) close();
        else if (status === 403 || status === 404) {
          entry.denied = true;
          changed(entry);
        }
      }
    } finally {
      if (entry.request === request) entry.request = undefined;
      active--;
      pump();
    }
  }

  function pump() {
    while (online && !closed && active < maxRequests) {
      const entry = queued.values().next().value;
      if (!entry) return;
      queued.delete(entry);
      const request = new AbortController();
      entry.request = request;
      entry.attempted = true;
      active++;
      void load(entry, request);
    }
  }

  function accept(
    entry: Entry,
    version: number,
    confirmed: boolean,
    restoredAfter?: bigint,
    profileOrder?: bigint,
  ) {
    if (entry.denied && !confirmed) return;
    if (profileOrder !== undefined && profileOrder < (entry.profileOrder ?? 0n))
      return;
    const newProfile =
      profileOrder !== undefined && profileOrder > (entry.profileOrder ?? 0n);
    if (newProfile) entry.profileOrder = profileOrder;
    const restored =
      restoredAfter !== undefined &&
      restoredAfter > (entry.restoredAfter ?? 0n);
    if (!restored) {
      if (
        !newProfile &&
        entry.version !== version &&
        !newer(version, entry.version)
      )
        return;
      if (version === entry.version && !(confirmed && entry.denied)) return;
    } else entry.restoredAfter = restoredAfter;
    drop(entry);
    entry.version = version;
    entry.denied = false;
    entry.attempted = false;
    changed(entry);
    queue(entry);
  }

  function project(entry: Entry, identity: ProfileAvatarIdentity) {
    if (
      entry.restoredAfter !== undefined &&
      BigInt(identity.nameObservation ?? "0") <= entry.restoredAfter
    )
      return;
    accept(
      entry,
      pictureVersion(identity),
      false,
      undefined,
      BigInt(identity.nameObservation ?? "0"),
    );
  }

  function close() {
    if (closed) return;
    closed = true;
    account.lifetime.removeEventListener("abort", close);
    for (const entry of entries.values()) {
      drop(entry);
      changed(entry);
      entry.listeners.clear();
    }
    entries.clear();
    unwatched = 0;
  }

  if (!closed)
    account.lifetime.addEventListener("abort", close, { once: true });

  return {
    close,
    snapshot(identity: ProfileAvatarIdentity) {
      const version = pictureVersion(identity);
      const entry = entries.get(identity.id);
      const retained =
        (entry?.profileOrder ?? 0n) > BigInt(identity.nameObservation ?? "0");
      return !closed && entry && (retained || !newer(version, entry.version))
        ? entry.image?.url
        : undefined;
    },
    watch(
      identity: ProfileAvatarIdentity,
      listener: () => void,
      track?: (setVisible: (visible: boolean) => void) => () => void,
    ) {
      const version = pictureVersion(identity);
      if (closed) return () => {};
      const { id } = identity;
      const existing = entries.get(id);
      if (existing && !existing.listeners.size) unwatched--;
      const entry = existing ?? {
        id,
        version,
        listeners: new Set(),
        visible: 0,
        attempted: false,
        denied: false,
      };
      entries.delete(id);
      entries.set(id, entry);
      project(entry, identity);
      entry.listeners.add(listener);
      let visible = false;
      let subscribed = true;
      const setVisible = (next: boolean) => {
        if (!subscribed || visible === next || (next && closed)) return;
        visible = next;
        if (next) {
          entry.visible++;
          // Move a newly visible image to the end of the retention order.
          entries.delete(id);
          entries.set(id, entry);
          queue(entry);
        } else if (--entry.visible === 0) {
          queued.delete(entry);
          const request = entry.request;
          entry.request = undefined;
          request?.abort();
          if (!entry.denied) entry.attempted = false;
          prune();
        }
      };
      const untrack = track?.(setVisible);
      if (!track) setVisible(true);
      return () => {
        if (!subscribed) return;
        untrack?.();
        entry.listeners.delete(listener);
        if (!closed && !entry.listeners.size) unwatched++;
        if (visible) setVisible(false);
        else prune();
        subscribed = false;
      };
    },
    project(identity: ProfileAvatarIdentity) {
      const entry = entries.get(identity.id);
      if (entry && !closed) project(entry, identity);
    },
    observe(identity: ProfileAvatarIdentity, restoredAfter?: bigint) {
      const entry = entries.get(identity.id);
      if (entry && !closed)
        accept(
          entry,
          pictureVersion(identity),
          true,
          restoredAfter,
          BigInt(identity.nameObservation ?? "0"),
        );
    },
    pictureChanged(identity: ProfileAvatarIdentity) {
      const entry = entries.get(identity.id);
      if (entry?.listeners.size && online && !closed)
        accept(entry, pictureVersion(identity), false);
    },
    visibleIds() {
      return [...entries.values()].flatMap((entry) =>
        entry.visible ? [entry.id] : [],
      );
    },
    failedImage(id: string, url: string) {
      const entry = entries.get(id);
      if (!entry || entry.image?.url !== url) return;
      drop(entry);
      entry.attempted = false;
      changed(entry);
    },
    revoke(id: string) {
      const entry = entries.get(id);
      if (!entry || entry.denied) return;
      drop(entry);
      entry.denied = true;
      changed(entry);
    },
    setOnline(value: boolean) {
      if (closed || online === value) return;
      online = value;
      if (!online) return;
      for (const entry of entries.values()) {
        if (!entry.request) entry.attempted = false;
        queue(entry);
      }
    },
  };
}

const avatarStores = new WeakMap<
  ProfileAvatarConnection,
  ReturnType<typeof createProfileAvatarStore>
>();

export function avatarsFor(account: ProfileAvatarConnection) {
  let avatars = avatarStores.get(account);
  if (!avatars) {
    const store = createProfileAvatarStore(account);
    avatars = store;
    avatarStores.set(account, store);
    authorsFor(account).observeConfirmedProfiles({
      changed(id, profile, restoredAfter) {
        if (profile) store.observe(profile, restoredAfter);
        else store.revoke(id);
      },
      close: store.close,
    });
  }
  return avatars;
}

export function publishAvatarRevision(
  account: ProfileAvatarConnection,
  identity: ProfileAvatarIdentity,
) {
  avatarStores.get(account)?.pictureChanged(identity);
}

export async function reconcileMountedProfiles(
  account: WorkspaceConnection,
  signal: AbortSignal,
  sessionIssue: (issue: "session" | "unauthorized") => void,
) {
  const statusIds = new Set(mountedStatusIdsFor(account.lifetime));
  const ids = [
    ...new Set([
      ...(avatarStores.get(account)?.visibleIds() ?? []),
      ...statusIds,
    ]),
  ];
  if (!ids.length) return;
  const authors = authorsFor(account);
  if (authors.isClosed()) return;
  const active = AbortSignal.any([account.lifetime, signal]);
  active.throwIfAborted();
  try {
    const query = { ids, usernames: [] };
    // Another window may have recorded a refusal while this one was offline.
    await account.readSavedProfiles(query);
    active.throwIfAborted();
    await reconcileReadScopes(
      active,
      visibleProfileBatches(ids).map(async (batch) => {
        const refreshed = await account.refreshSavedProfiles(
          { ids: batch, usernames: [] },
          active,
        );
        active.throwIfAborted();
        const returned = new Set(refreshed.map(({ id }) => id));
        // Only a signed exact refusal establishes a visibility change.
        await reconcileReadScopes(
          active,
          batch
            .filter((id) => statusIds.has(id) && !returned.has(id))
            .map((id) =>
              account.readConversationRecipient(
                { kind: "user-id", id },
                active,
              ),
            ),
        );
      }),
    );
    active.throwIfAborted();
  } catch (error) {
    active.throwIfAborted();
    const issue = workspaceFailure(error, "network");
    if (issue === "session" || issue === "unauthorized") {
      authors.close();
      sessionIssue(issue);
    }
  }
}
