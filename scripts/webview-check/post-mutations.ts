import { invoke } from "@tauri-apps/api/core";
import type { PostEventWrite } from "../../src/mattermost/channel-post-event-history.ts";
import { channelPostChange } from "../../src/mattermost/channel-post-records.ts";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import { type Configuration, PostsApi } from "../../vendor/mattermost/index.js";

export async function checkPostMutations(
  root: Configuration,
  prefixed: Configuration,
  channelId: string,
  account: Awaited<ReturnType<typeof openAccountRestConnection>>,
  userId: string,
) {
  const post = await new PostsApi(root).createPost({
    createPostRequest: {
      channelId,
      message: "Root **text**",
      pendingPostId: "fixture:root",
    },
  });
  if (
    post.id !== "ownpostroot".padEnd(26, "0") ||
    post.channelId !== channelId ||
    post.pendingPostId !== "fixture:root"
  )
    throw Error("root post creation lost its identity");
  const message = "Ответ 👋\nв треде";
  const reply = await new PostsApi(prefixed).createPost({
    setOnline: false,
    createPostRequest: {
      channelId,
      rootId: post.id,
      pendingPostId: "fixture:reply",
      message,
    },
  });
  if (
    reply.rootId !== post.id ||
    reply.id !== "ownpostreply".padEnd(26, "0") ||
    reply.message !== message ||
    reply.pendingPostId !== "fixture:reply"
  )
    throw Error("reply creation lost its root or message");
  const siblingId = "ownpostsibling".padEnd(26, "0");
  const firstFile = "f".repeat(26);
  const keptFile = "g".repeat(26);
  const addedFile = "h".repeat(26);
  const declinedFile = "i".repeat(26);
  const originalFiles = [firstFile, keptFile];
  const savedPost = {
    userId,
    channelId,
    createAt: 100,
    updateAt: 100,
    editAt: 0,
    deleteAt: 0,
    type: "",
    hashtags: "",
    isPinned: false,
  };
  async function observeHistory(
    changes: ReturnType<typeof channelPostChange>[],
  ) {
    const load = await invoke<number>("begin_channel_history_load", {
      rid: account.rid,
      channelId,
    });
    return invoke<PostEventWrite>("store_channel_history_changes", {
      rid: account.rid,
      load,
      changes,
    });
  }
  const seed = await observeHistory([
    channelPostChange(channelId, post.id, {
      ...savedPost,
      id: post.id,
      rootId: "",
      message: "Root **text**",
    }),
    channelPostChange(channelId, reply.id, {
      ...savedPost,
      id: reply.id,
      rootId: post.id,
      message,
      fileIds: originalFiles,
    }),
    channelPostChange(channelId, siblingId, {
      ...savedPost,
      id: siblingId,
      rootId: post.id,
      message: "Sibling",
    }),
  ]);
  if (seed.kind !== "applied" || seed.changes.length !== 3)
    throw Error("Could not seed the signed post mutation fixture");
  const api = new PostsApi(prefixed);
  const edited = await api.patchPost({
    postId: reply.id,
    patchPostRequest: { message: "Отредактировано ✎", props: { note: true } },
  });
  if (
    edited.id !== reply.id ||
    edited.rootId !== post.id ||
    edited.message !== "Отредактировано ✎"
  )
    throw Error("partial post edit lost its root or message");
  const history = await api.getEditHistoryForPost({ postId: reply.id });
  if (
    history.length !== 2 ||
    !history.every(
      (row) =>
        row.originalId === reply.id &&
        row.rootId === post.id &&
        row.channelId === channelId,
    ) ||
    history[0].id !== "d".repeat(26) ||
    history[0].message !== "Second revision" ||
    history[0].editAt !== 200 ||
    history[0].deleteAt !== 300 ||
    history[1].id !== "b".repeat(26) ||
    history[1].message !== "First revision" ||
    history[1].editAt !== 0 ||
    history[1].deleteAt !== 200
  )
    throw Error(
      "Post edit history lost its ordered revisions or original identity",
    );
  const target = {
    id: reply.id,
    userId,
    channelId,
    rootId: post.id,
  };
  const draftLocation = { channelId, rootId: post.id };
  const previousDraft = await account.readDraft(draftLocation);
  const draft = await account.saveDraft({
    ...draftLocation,
    expectedRevision: previousDraft.revision,
    message: "Unsent reply to the same root",
  });
  if (draft.kind !== "saved") throw Error("Could not save the ordinary draft");
  const revisions = await account.readPostEditHistory(target);
  if (
    revisions.length !== 2 ||
    revisions[0].id !== history[0].id ||
    revisions[0].message !== "Second revision" ||
    revisions[0].timestamp !== 200 ||
    revisions[1].id !== history[1].id ||
    revisions[1].message !== "First revision" ||
    revisions[1].timestamp !== 100
  )
    throw Error(
      "The signed account lost a historical message or its timestamp",
    );
  const savedAtNotification: ReturnType<typeof account.readSavedPost>[] = [];
  const stop = account.subscribeToChannelHistory(
    channelId,
    (_signal, changes) => {
      const id = changes?.[0]?.id;
      if (id) savedAtNotification.push(account.readSavedPost(channelId, id));
    },
  );
  try {
    const changed = await account.editPublishedPostMessage(
      target,
      "Правка **через аккаунт**\nСо второй строки",
    );
    const edited = await savedAtNotification[0];
    if (
      changed.id !== reply.id ||
      changed.message !== "Rendered edit" ||
      changed.messageSource !== "Правка **через аккаунт**\nСо второй строки" ||
      changed.editAt !== 302 ||
      edited?.message !== changed.message ||
      edited.messageSource !== changed.messageSource ||
      !sameFiles(changed.attachments?.fileIds, originalFiles) ||
      !sameFiles(edited.attachments?.fileIds, originalFiles)
    )
      throw Error(
        "The signed account did not store the canonical edit before notifying",
      );
    const event = await observeHistory([
      channelPostChange(channelId, reply.id, {
        ...savedPost,
        id: reply.id,
        rootId: post.id,
        updateAt: changed.updateAt,
        message: "Different text with the same server timestamp",
        fileIds: originalFiles,
      }),
    ]);
    const last = event.kind === "applied" ? event.changes[0] : undefined;
    if (last?.kind !== "save" || last.message !== changed.message)
      throw Error("The channel event receipt replaced the confirmed text");
    for (const [message, requested, confirmed] of [
      ["Replace published file", [keptFile, addedFile], [addedFile, keptFile]],
      ["Confirm partial edit", [addedFile, declinedFile], [addedFile]],
      ["Clear published files", [], []],
    ] as const) {
      const updated = await account.editPublishedPostMessage(target, {
        message,
        fileIds: requested,
      });
      const persisted = await savedAtNotification.at(-1);
      if (
        updated.message !== message ||
        updated.rootId !== post.id ||
        !sameFiles(updated.attachments?.fileIds, confirmed) ||
        persisted?.message !== message ||
        !sameFiles(persisted.attachments?.fileIds, confirmed)
      )
        throw Error(
          `SQLite did not publish the server's file set for "${message}"`,
        );
    }
    const reopened = await openAccountRestConnection(account.basePath, userId);
    try {
      const edited = await reopened.readSavedPost(channelId, reply.id);
      const unsent = await reopened.readDraft(draftLocation);
      if (
        edited?.message !== "Clear published files" ||
        !sameFiles(edited.attachments?.fileIds, []) ||
        unsent.message !== draft.draft.message ||
        unsent.revision !== draft.draft.revision
      )
        throw Error("Reopening SQLite lost the file edit or the unsent draft");
    } finally {
      await reopened.close();
    }
    await account.deletePublishedPost(target);
    if (
      (await savedAtNotification[4]) !== null ||
      (await account.readSavedPost(channelId, siblingId))?.message !==
        "Sibling" ||
      (await account.readSavedPost(channelId, post.id))?.rootId !== null ||
      (await account.readDraft(draftLocation)).revision !== draft.draft.revision
    )
      throw Error(
        "The reply deletion changed the root or its neighboring reply",
      );
    await account.deletePublishedPost({
      id: post.id,
      userId,
      channelId,
      rootId: null,
    });
    if (savedAtNotification.length !== 6)
      throw Error("Missing notification after root deletion");
    if ((await savedAtNotification[5]) !== null)
      throw Error("The root still existed when subscribers were notified");
  } finally {
    stop();
  }
  const restored = await openAccountRestConnection(account.basePath, userId);
  try {
    for (const id of [post.id, reply.id, siblingId])
      if ((await restored.readSavedPost(channelId, id)) !== null)
        throw Error("The deleted thread survived reopening native history");
    const cleared = await restored.readDraft(draftLocation);
    const late = await restored.saveDraft({
      ...draftLocation,
      expectedRevision: draft.draft.revision,
      message: "Delayed text from another window",
    });
    if (
      cleared.message !== "" ||
      cleared.revision === draft.draft.revision ||
      late.kind !== "conflict" ||
      late.draft.revision !== cleared.revision
    )
      throw Error(
        "The draft survived confirmed deletion or accepted a late write",
      );
  } finally {
    await restored.close();
  }
}

function sameFiles(
  actual: readonly string[] | undefined,
  expected: readonly string[],
) {
  return (
    actual?.length === expected.length &&
    expected.every((id, index) => actual[index] === id)
  );
}
