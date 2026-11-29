import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

export async function checkSyncedDrafts(
  basePath: string,
  userId: string,
  observed: (step: string, name: string) => Promise<void>,
) {
  const account = await openAccountRestConnection(basePath, userId);
  const teamId = "t".repeat(26);
  const location = { channelId: "c".repeat(26), rootId: "r".repeat(26) };
  const localText = "Local only";
  let closed = false;
  try {
    const before = await account.readDraft(location);
    const saved = await account.saveDraft({
      ...location,
      expectedRevision: before.revision,
      message: localText,
    });
    if (saved.kind !== "saved") throw Error("Could not save the local draft");
    await account.readDraftCollection(teamId);

    const initial = await account.readSyncedDrafts(teamId);
    if (initial.kind !== "available" || initial.drafts.length)
      throw Error("Expected an empty signed server snapshot");

    if (!(await account.refreshWorkspaceServerPolicy()))
      throw Error("Could not prepare the signed account event route");
    const socket = new AbortController();
    let received!: () => void;
    const ready = new Promise<void>((resolve) => {
      received = resolve;
    });
    const observer = account.observeChannelEvents(async (notice) => {
      if (
        notice.kind === "posts" &&
        notice.changes.some(({ postId }) => postId === location.rootId)
      )
        received();
    }, socket.signal);
    try {
      await Promise.race([
        ready,
        observer.then(() => {
          throw Error("The account observer retired before its receipt");
        }),
      ]);
      const remote = await account.upsertSyncedDraft(location, {
        message: "Signed server draft",
        createAt: 100,
      });
      if (
        remote.kind !== "saved" ||
        remote.draft.userId !== userId ||
        remote.draft.rootId !== location.rootId ||
        remote.draft.createAt !== 100 ||
        remote.draft.updateAt !== 200
      )
        throw Error("Invalid signed server draft");
    } finally {
      socket.abort();
      await observer;
    }
    if ((await account.deleteSyncedDraft(location)).kind !== "deleted")
      throw Error("The stopped observer still owned the draft deletion");

    const controller = new AbortController();
    const reason = new Error("Fixture draft read cancelled");
    const cancelled = account
      .readSyncedDrafts(teamId, controller.signal)
      .catch((error: unknown) => error);
    await observed("received", "synced-draft-user-abort");
    controller.abort(reason);
    await observed("closed", "synced-draft-user-abort");
    if ((await cancelled) !== reason)
      throw Error("A cancelled draft read published a server snapshot");

    const pending = account
      .readSyncedDrafts(teamId)
      .catch((error: unknown) => error);
    await observed("received", "synced-draft-owner-close");
    await account.close();
    closed = true;
    await observed("closed", "synced-draft-owner-close");
    if ((await pending) !== "cancelled")
      throw Error("A retired account accepted a late draft reply");

    const reopened = await openAccountRestConnection(basePath, userId);
    try {
      const current = await reopened.readSyncedDrafts(teamId);
      if (
        current.kind !== "available" ||
        current.drafts.length !== 1 ||
        current.drafts[0].message !== "New connection snapshot" ||
        (await reopened.readDraft(location)).message !== localText
      )
        throw Error(
          "The reopened account did not keep its own draft lifetimes",
        );
    } finally {
      await reopened.close();
    }
  } finally {
    if (!closed) await account.close();
  }
}
