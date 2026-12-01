import { invoke } from "@tauri-apps/api/core";
import { isAndroid } from "../../src/build-platform.ts";
import { composerPostMentions } from "../../src/channels/composer-mentions.ts";
import { resolveComposerSubmission } from "../../src/channels/composer-submission.ts";
import { readGroupMentionAudience } from "../../src/channels/group-mention-audience.ts";
import { readPostMentionDecision } from "../../src/channels/post-mention-decision.ts";
import { openPostNavigation } from "../../src/channels/post-navigation.ts";
import { readProfileImage } from "../../src/mattermost/account-profile-image.ts";
import { inspectInstallation } from "../../src/mattermost/inspect-installation.ts";
import {
  openAccountRestConnection,
  openNativeRestConnection,
} from "../../src/mattermost/native-rest.ts";
import { sidebarPreferences } from "../../src/mattermost/workspace-preferences.ts";
import {
  BookmarksApi,
  ChannelsApi,
  Configuration,
  FetchError,
  FilesApi,
  type InitOverrideFunction,
  ResponseError,
  StatusApi,
  SystemApi,
  ThreadsApi,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import { checkAccountResponses } from "./account.ts";
import { checkAccountThreadReadState } from "./account-thread-read-state.ts";
import {
  checkChannelFormatting,
  checkPublishedLinkKey,
} from "./channel-formatting.tsx";
import { checkMembershipChanges } from "./channel-membership-change.ts";
import { checkChannelRefresh } from "./channel-refresh.ts";
import { checkCloseKnownConversation } from "./close-known-conversation.ts";
import { checkCollectionWindow } from "./collection-window.tsx";
import { checkCommandSuggestions } from "./command-suggestions.ts";
import { checkDraftWrites } from "./composer-drafts.ts";
import { checkConnectServer } from "./connect-server.tsx";
import {
  checkConversationVisibility,
  checkStoredConversationVisibility,
} from "./conversation-visibility.ts";
import { checkCustomEmojiCatalog } from "./custom-emoji-catalog.ts";
import {
  checkDraftCollection,
  checkDraftFileWorkspace,
  checkPostEditFileOwnership,
} from "./draft-file-workspace.ts";
import { androidFixtureStep, fixtureStep } from "./fixture-step.ts";
import { checkChannelHistory } from "./history.ts";
import { prepareHistoryLoads } from "./history-loads.ts";
import { checkUnavailableHistoryServer } from "./local-history.ts";
import { checkMentionPeople } from "./mention-people.ts";
import { checkObservedPresence } from "./observed-presence.ts";
import { checkOpenChannelEvents } from "./open-channel-events.tsx";
import { checkOpenSchedule } from "./open-schedule.tsx";
import { checkOpenTimelineCommits } from "./open-timeline-commits.tsx";
import { checkOpenWorkingDrafts } from "./open-working-drafts.tsx";
import { checkOriginalAcquisition } from "./original-acquisition.ts";
import { checkOwnDraftEvents } from "./own-draft-events.ts";
import { checkOwnMembershipEvents } from "./own-membership-events.ts";
import { checkOwnPresenceIndicator } from "./own-presence-indicator.tsx";
import { checkOwnStatusWrite } from "./own-status-write.ts";
import { checkPostAcknowledgements } from "./post-acknowledgements.ts";
import { checkCollectionRemoval } from "./post-collections.ts";
import { checkPostContext } from "./post-context.ts";
import { checkPostMutations } from "./post-mutations.ts";
import { checkPostReactions } from "./post-reactions.ts";
import { checkPostReminder } from "./post-reminder.ts";
import { omittedProfileSample } from "./profile-batch-sample.ts";
import { checkOwnReminderReceipts } from "./reminder-receipts.ts";
import { checkResultTraversal } from "./result-traversal.ts";
import { checkScheduleAttempt } from "./schedule-attempt.ts";
import { checkScheduledPosts } from "./scheduled-posts.ts";
import { checkSidebarDisplaySettings } from "./sidebar-display-settings.ts";
import { checkStoredPostAcknowledgements } from "./stored-post-acknowledgements.ts";
import { checkStoredPostReminders } from "./stored-post-reminders.ts";
import {
  checkRetainedSchedule,
  checkStoredSchedule,
} from "./stored-schedule.ts";
import { checkSubmissions } from "./submission.ts";
import { checkFileSubmissions } from "./submission-files.ts";
import { checkStoredSyncedDrafts, checkSyncedDrafts } from "./synced-drafts.ts";
import { checkTeamImage } from "./team-image.ts";
import {
  checkManagedCategoryAssignments,
  checkTeamReads,
} from "./team-reads.ts";
import { checkRoleStorage } from "./team-role-storage.ts";
import { checkThreadInbox } from "./thread-inbox.ts";
import { checkAccountThreadList, checkThreadList } from "./thread-list.ts";
import { checkUnreadThread } from "./unread-thread.ts";
import { withVisibleTestWindow } from "./visible-window.ts";
import { checkWorkspaceSettings } from "./workspace-settings.ts";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}

async function rejected(action: Promise<unknown>) {
  try {
    await action;
  } catch (error) {
    return error;
  }
  throw Error("generated request unexpectedly succeeded");
}

export function controlObservation(
  control: Awaited<ReturnType<typeof openNativeRestConnection>>,
) {
  return async (step: string, name: string) => {
    const response = await control.fetchApi(
      `${control.basePath}/api/v4/system/ping?step=${step}&case=${name}`,
    );
    check(
      response.status === 204 && response.body === null,
      "generated-control",
    );
  };
}

async function checkFormatting(
  observed: ReturnType<typeof controlObservation>,
  widths?: readonly number[],
) {
  return checkChannelFormatting(
    (kind, width, phase) =>
      observed(
        phase === "up" ? "format-right-up" : "format-right",
        `${kind}-${width}`,
      ),
    isAndroid
      ? {
          swipe: (axis, coordinates) =>
            observed("table-swipe", [axis, ...coordinates].join(",")),
          rotate: (orientation) => observed("table-rotation", orientation),
          rotateCode: (orientation) => observed("code-rotation", orientation),
          tap: (phase, coordinates) =>
            observed("code-tap", [phase, ...coordinates].join(",")),
          back: () => observed("code-back", ""),
          longPress: (x, y) => observed("table-selection", `press,${x},${y}`),
          allowSelection: (allowed) =>
            observed("table-selection", allowed ? "allow" : "deny"),
        }
      : undefined,
    widths,
  );
}

export async function checkDesktopFormatting(width: 320 | 820, port: string) {
  const control = await fixtureStep("connect-formatting-driver", () =>
    openNativeRestConnection(`https://127.0.0.1:${port}`),
  );
  try {
    const observed = controlObservation(control);
    const times = await checkFormatting(observed, [width]);
    await fixtureStep("report-format-times", () =>
      observed("format-times", encodeURIComponent(JSON.stringify(times))),
    );
  } finally {
    await fixtureStep("close-formatting-driver", () => control.close());
  }
}

async function checkTeamLoadOwnership(rid: number, other: number) {
  const begin = () => invoke<number>("begin_team_directory_load", { rid });
  const store = (handle: number, load: number, teams: unknown) =>
    invoke<boolean>("store_team_directory", {
      rid: handle,
      load,
      teams,
      preferences: sidebarPreferences("u".repeat(26), []),
    });
  const older = await begin();
  const current = await begin();
  check(!(await store(rid, older, [])), "replaced-team-directory-load");
  check(
    (await rejected(store(other, current, []))) === "unknown_directory_load",
    "foreign-team-directory-load",
  );
  check(
    (await rejected(store(rid, current, [{}]))) === "invalid_directory",
    "invalid-team-directory",
  );
  check(
    (await rejected(store(rid, current, []))) === "unknown_directory_load",
    "consumed-invalid-directory-load",
  );
}

export async function checkGeneratedRequests(ports: string[]) {
  const origin = `https://127.0.0.1:${ports[0]}`;
  await fixtureStep("result-traversal", () =>
    checkResultTraversal(`${origin}/collection-window`),
  );
  await androidFixtureStep("collection-window", () =>
    checkCollectionWindow(`${origin}/collection-window`, ports[1]),
  );
  await androidFixtureStep("unavailable-history", () =>
    checkUnavailableHistoryServer(origin),
  );
  await prepareHistoryLoads(origin);
  const root = await openNativeRestConnection(origin);
  const prefixed = await openNativeRestConnection(`${origin}/team/chat///`);
  const control = await openNativeRestConnection(
    `https://127.0.0.1:${ports[1]}`,
  );
  const foreign = await openNativeRestConnection(
    `https://127.0.0.1:${ports[2]}`,
  );
  const userId = "Abc01234567890123456789012";
  const accountRoot = await openAccountRestConnection(origin, userId);
  const accountPrefix = await openAccountRestConnection(
    prefixed.basePath,
    userId,
  );
  if (
    navigator.userAgent.includes("Android") &&
    ("saveAttachment" in accountPrefix ||
      "saveCachedAttachment" in accountPrefix)
  )
    throw Error("Android exposes a desktop file dialog");
  const query = { useRestSemantics: true };
  const api = new SystemApi(new Configuration(prefixed));
  function scenario(name: string, signal?: AbortSignal): InitOverrideFunction {
    return async ({ init }) => {
      const headers = new Headers(init.headers);
      headers.set("X-Test-Case", name);
      return { headers, signal };
    };
  }
  const observed = controlObservation(control);
  async function checkAbort(
    name: string,
    send: (overrides: InitOverrideFunction) => Promise<{ raw: Response }>,
  ) {
    const beforeHeaders = new AbortController();
    const pending = rejected(send(scenario("headers", beforeHeaders.signal)));
    await Promise.race([
      observed("received", `${name}-headers`),
      pending.then(() => {
        throw Error(`${name}-ended-before-server-received`);
      }),
    ]);
    const reason = new Error("fixture cancelled");
    beforeHeaders.abort(reason);
    const stopped = await pending;
    check(
      stopped instanceof FetchError && stopped.cause === reason,
      `${name}-abort-headers`,
    );
    await observed("closed", `${name}-headers`);

    const duringBody = new AbortController();
    const { raw } = await send(scenario("body", duringBody.signal));
    check(raw.body, `${name}-missing-body`);
    const reader = raw.body.getReader();
    check(
      new TextDecoder().decode((await reader.read()).value) === "A",
      `${name}-first-byte`,
    );
    const tail = rejected(reader.read());
    duringBody.abort(reason);
    check((await tail) === reason, `${name}-abort-body`);
    await fixtureStep(`acknowledge-${name}-body-close`, () =>
      observed("closed", `${name}-body`),
    );
  }
  try {
    const teamId = "Team0123456789012345678901";
    await fixtureStep("managed-category-assignments", () =>
      checkManagedCategoryAssignments(accountPrefix, teamId, observed),
    );
    await fixtureStep("draft-file-workspace", () =>
      checkDraftFileWorkspace(
        accountPrefix,
        accountRoot,
        root.rid,
        userId,
        observed,
      ),
    );
    await fixtureStep("post-edit-file-ownership", () =>
      checkPostEditFileOwnership(accountPrefix, userId, observed),
    );
    const signed = new Configuration(accountPrefix);
    await fixtureStep("create-channel-bookmark", async () => {
      const channelId = "c".repeat(26);
      const bookmarks = new BookmarksApi(signed);
      const created = await bookmarks.createChannelBookmarkRaw({
        channelId,
        connectionId: "fixture-bookmark-connection",
        createChannelBookmarkRequest: {
          type: "link",
          displayName: "Guide",
          linkUrl: "https://example.invalid/guide",
        },
      });
      const bookmark = await created.value();
      check(
        created.raw.status === 201 &&
          bookmark.id === "k".repeat(26) &&
          bookmark.channelId === channelId &&
          bookmark.displayName === "Guide",
        "signed channel bookmark creation",
      );
    });
    await fixtureStep("mutate-account-bookmarks", async () => {
      const channelId = "w".repeat(26);
      const linkUrl = "https://example.invalid/guide";
      const created = await accountPrefix.createChannelBookmark(channelId, {
        type: "link",
        displayName: "Guide",
        linkUrl,
      });
      check(created.id === "k".repeat(26), "account bookmark created ID");
      const own = await accountPrefix.updateChannelBookmark(
        channelId,
        created,
        {
          imageUrl: "",
          emoji: "",
        },
      );
      check(
        own.updated.id === created.id && own.removedId === null,
        "own bookmark keeps its ID",
      );
      const foreign = { ...created, id: "v".repeat(26) };
      const change = await accountPrefix.updateChannelBookmark(
        channelId,
        foreign,
        {
          displayName: "Revised",
        },
      );
      check(
        change.updated.id === "r".repeat(26) &&
          change.updated.name === "Revised" &&
          change.removedId === foreign.id,
        "foreign bookmark replaced",
      );
      const board = "b".repeat(26);
      const sorted = await accountPrefix.moveChannelBookmark(
        channelId,
        board,
        0,
      );
      check(
        sorted.length === 2 &&
          sorted[0].id === board &&
          sorted[1].id === created.id &&
          sorted[1].imageUrl === "https://[fe80::1%25en0]/icon.png",
        "account bookmark board moved to zero and stored image URL preserved",
      );
      check(
        (await accountPrefix.deleteChannelBookmark(
          channelId,
          change.updated,
        )) === change.updated.id,
        "account bookmark confirmed deletion",
      );
      const refusal = await rejected(
        accountPrefix.deleteChannelBookmark(channelId, {
          ...created,
          id: "d".repeat(26),
        }),
      );
      check(
        refusal instanceof ResponseError &&
          refusal.response.status === 403 &&
          (await refusal.response.json()).id ===
            "api.context.permissions.app_error",
        "account bookmark preserves the server's permission refusal",
      );
    });
    if (isAndroid) {
      const times = await androidFixtureStep("message-formatting", () =>
        checkFormatting(observed),
      );
      await fixtureStep("report-format-times", () =>
        observed("format-times", encodeURIComponent(JSON.stringify(times))),
      );
    }
    await checkPublishedLinkKey(() => observed("format-link", ""));
    await fixtureStep("generated-root-ping", async () => {
      const atRoot = await new SystemApi(new Configuration(root)).getPing(
        query,
      );
      check(atRoot.status === "OK", "generated-root");
    });
    await fixtureStep("generated-prefixed-pings", async () => {
      const first = await api.getPing(query);
      const second = await api.getPing(query);
      check(
        first.status === "OK" && second.status === "OK",
        "generated-prefix",
      );
    });
    await fixtureStep("signed-mention-people", () =>
      checkMentionPeople(origin, observed),
    );
    const anonymousUser = new UsersApi(new Configuration(root));
    const unauthenticated = await rejected(
      anonymousUser.getUserRaw({ userId: "me" }),
    );
    check(
      unauthenticated instanceof ResponseError &&
        unauthenticated.response.status === 401,
      "generated-user-auth",
    );
    check(
      (await unauthenticated.response.json()).message === "session required",
      "generated-user-error-body",
    );
    const users = new UsersApi(signed);
    const lookup = { ids: [] as string[], usernames: ["unknown", "fixture"] };
    check(
      !Object.keys((await accountPrefix.readSavedProfiles(lookup)).profiles)
        .length,
      "cold-profile-store",
    );
    await accountPrefix.refreshSavedProfiles(lookup);
    const named = await accountPrefix.readSavedProfiles(lookup);
    const picture = named.profiles[userId];
    check(
      named.usernames.fixture === userId &&
        picture?.username === "fixture" &&
        picture.lastPictureUpdate === -23 &&
        picture.timeZone === "Asia/Tokyo" &&
        !Object.hasOwn(named.usernames, "unknown"),
      "stored-profile-by-name",
    );
    check(
      !Object.keys((await accountRoot.readSavedProfiles(lookup)).profiles)
        .length,
      "isolated-profile-store",
    );
    await fixtureStep("profile-batch-failure-scope", async () => {
      const { id, username, formerId, description, unavailableUsername } =
        omittedProfileSample;
      const former = await accountPrefix.refreshVisiblePerson(formerId);
      check(former?.username === username, "signed former alias owner");
      const saved = { ids: [id, formerId], usernames: [username] };
      check(
        (await accountPrefix.readSavedProfiles(saved)).usernames[username] ===
          formerId,
        "initial signed alias lookup",
      );
      await accountPrefix.refreshSavedProfiles({
        ids: [],
        usernames: [username],
      });
      const initial = await accountPrefix.readSavedProfiles(saved);
      check(
        initial.profiles[id]?.botDescription === description &&
          initial.usernames[username] === id,
        "profile omission fixture must seed both native SQLite lookups",
      );
      const failure = await rejected(
        accountPrefix.refreshSavedProfiles({
          ids: [id],
          usernames: [unavailableUsername],
        }),
      );
      check(
        failure instanceof ResponseError && failure.response.status === 503,
        "separate username failure after a complete ID response",
      );
      const reopened = await openAccountRestConnection(
        prefixed.basePath,
        userId,
      );
      try {
        const after = await reopened.readSavedProfiles(saved);
        check(
          after.profiles[id]?.botDescription === description &&
            after.usernames[username] === id,
          "an ID omission and a username 503 must retain the saved profile and alias across account connections",
        );
        check(
          (await reopened.refreshVisiblePerson(id)) === null,
          "an exact profile refusal must report the person unavailable",
        );
        const refused = await accountPrefix.readSavedProfiles(saved);
        check(
          !Object.hasOwn(refused.profiles, id) &&
            !Object.hasOwn(refused.usernames, username) &&
            refused.profiles[formerId]?.id === formerId,
          "an exact refusal removes the current identity and alias without bringing the former owner back",
        );
      } finally {
        await reopened.close();
      }
    });
    check(
      (await rejected(
        invoke("store_channel_profiles", {
          rid: accountPrefix.rid,
          load: await invoke<number>("begin_channel_profile_load", {
            rid: accountPrefix.rid,
          }),
          profiles: [{ id: userId, unexpected: "invalid" }],
        }),
      )) === "invalid_directory",
      "invalid-profile-shape",
    );
    const exact = await users.getUserByEmail({
      email: "fixture+dm@example.test",
    });
    check(
      exact.id === userId && exact.username === "fixture",
      "generated-exact-email",
    );
    const byName = await users.getUserByUsername({ username: "fixture" });
    check(byName.id === exact.id, "generated-exact-username");
    const withPunctuation = await users.getUserByEmail({
      email: "fixture+dm?#@example.test",
    });
    check(withPunctuation.id === exact.id, "generated-exact-email-punctuation");
    const withPercent = await users.getUserByEmail({
      email: "fixture%42@example.test",
    });
    check(withPercent.id === exact.id, "generated-exact-email-percent");
    const remote = await rejected(
      users.getUserByUsername({ username: "fixture:remote" }),
    );
    check(
      remote instanceof ResponseError && remote.response.status === 404,
      "generated-remote-username",
    );
    for (const email of [
      "fixture@example.test/extra",
      "fixture%2F@example.test",
      "fixture%2%46@example.test",
    ]) {
      const deniedProfile = await rejected(users.getUserByEmail({ email }));
      check(
        deniedProfile instanceof FetchError &&
          deniedProfile.cause instanceof TypeError &&
          deniedProfile.cause.cause === "operation_denied",
        "generated-profile-encoded-separator",
      );
    }
    const exactRecipient = await accountPrefix.readConversationRecipient({
      kind: "email",
      email: "recipient+dm?#%42@example.test",
    });
    check(
      exactRecipient?.id === userId && !("email" in exactRecipient),
      "recipient email",
    );
    check(
      (
        await accountPrefix.readConversationRecipient({
          kind: "username",
          name: "recipient-new",
        })
      )?.id === "v".repeat(26),
      "uncached recipient username",
    );
    check(
      (
        await accountPrefix.readConversationRecipient({
          kind: "user-id",
          id: userId,
        })
      )?.username === "fixture",
      "own recipient ID",
    );
    const afterExactRead = await accountPrefix.readSavedProfiles(lookup);
    check(
      afterExactRead.profiles[userId]?.timeZone === picture.timeZone &&
        afterExactRead.profiles[userId]?.lastPictureUpdate ===
          picture.lastPictureUpdate,
      "exact recipient retains the fixture timezone and picture",
    );
    const remoteId = "z".repeat(26);
    await invoke("store_channel_profiles", {
      rid: accountPrefix.rid,
      load: await invoke<number>("begin_channel_profile_load", {
        rid: accountPrefix.rid,
      }),
      profiles: [
        {
          ...picture,
          id: remoteId,
          username: "fixture:remote",
          remoteUsername: "fixture",
        },
      ],
    });
    check(
      (
        await accountPrefix.readConversationRecipient({
          kind: "username",
          name: "fixture",
        })
      )?.id === userId,
      "display alias cannot replace canonical local name",
    );
    const remoteTarget = { kind: "username", name: "fixture:remote" } as const;
    const knownRemote =
      await accountPrefix.readConversationRecipient(remoteTarget);
    check(
      knownRemote?.id === remoteId && knownRemote.remoteUsername === "fixture",
      "known remote recipient",
    );
    check(
      (await accountRoot.readConversationRecipient(remoteTarget)) === null,
      "recipient owner isolation",
    );
    const stopRecipient = new AbortController();
    const abortedRecipient = rejected(
      accountPrefix.readConversationRecipient(
        { kind: "username", name: "recipient-hold" },
        stopRecipient.signal,
      ),
    );
    await Promise.race([
      observed("received", "recipient-hold"),
      abortedRecipient.then(() => {
        throw Error("recipient ended before reaching server");
      }),
    ]);
    const recipientChanged = new Error("changed recipient");
    stopRecipient.abort(recipientChanged);
    check((await abortedRecipient) === recipientChanged, "abort recipient");
    await observed("closed", "recipient-hold");
    const image = await users.getProfileImage({ userId });
    const bytes = new DataView(await image.arrayBuffer());
    check(
      image.type === "image/png" &&
        bytes.getUint32(0) === 0x89504e47 &&
        bytes.getUint32(16) === 48 &&
        bytes.getUint32(20) === 48,
      "generated-profile-image",
    );
    const avatar = await accountPrefix.readProfileImage(picture);
    const original = new Uint8Array(bytes.buffer);
    const encoded = new Uint8Array(await avatar.arrayBuffer());
    check(
      avatar.type === "image/png" &&
        original.length === encoded.length &&
        original.every((byte, index) => byte === encoded[index]),
      "account-profile-image",
    );
    const leaving = new AbortController();
    const heldImage = rejected(
      accountPrefix.readProfileImage(
        { id: userId, lastPictureUpdate: 97 },
        leaving.signal,
      ),
    );
    await Promise.race([
      observed("received", "profile-image-cancel"),
      heldImage.then(() => {
        throw Error("profile-image-ended-early");
      }),
    ]);
    const leaveReason = new Error("profile selection changed");
    leaving.abort(leaveReason);
    check((await heldImage) === leaveReason, "profile-image-abort");
    await observed("closed", "profile-image-cancel");
    const retiredAvatar = await openAccountRestConnection(
      prefixed.basePath,
      userId,
    );
    const retiredRequest = rejected(
      retiredAvatar.readProfileImage({ id: userId, lastPictureUpdate: 98 }),
    );
    await Promise.race([
      observed("received", "profile-image-retire"),
      retiredRequest.then(() => {
        throw Error("profile-image-retired-early");
      }),
    ]);
    await retiredAvatar.close();
    const failure = await retiredRequest;
    const transportFailure =
      failure instanceof FetchError ? failure.cause : failure;
    check(
      transportFailure instanceof TypeError &&
        (transportFailure.cause === "cancelled" ||
          transportFailure.cause === "unknown_connection"),
      "retired-profile-image",
    );
    await observed("closed", "profile-image-retire");
    check(
      (await rejected(
        retiredAvatar.readProfileImage({ id: userId, lastPictureUpdate: 23 }),
      )) === "unknown_connection",
      "closed-profile-image",
    );
    const dropping = new Configuration({
      ...accountPrefix,
      async fetchApi(input, init) {
        const response = await accountPrefix.fetchApi(input, init);
        check(response.status === 200, "profile-image-before-disconnect");
        await observed("disconnect", "profile-image-network");
        return response;
      },
    });
    const disconnection = await rejected(
      readProfileImage(dropping, { id: userId, lastPictureUpdate: 99 }),
    );
    check(
      disconnection instanceof TypeError && disconnection.cause === "network",
      "profile-image-network",
    );
    await observed("closed", "profile-image-network");
    await fixtureStep("signed-team-image", () =>
      checkTeamImage(accountPrefix, userId, observed),
    );
    const batch = { requestBody: [userId, "b".repeat(26)], since: 123 };
    const profiles = await (await users.getUsersByIdsRaw(batch)).value();
    check(
      profiles.length === 2 &&
        profiles[0]?.id === batch.requestBody[1] &&
        profiles[0].firstName === "Юлия" &&
        profiles[1]?.id === userId,
      "generated-user-batch",
    );
    const statuses = await new StatusApi(signed).getUsersStatusesByIds({
      requestBody: batch.requestBody,
    });
    const [peerStatus, selfStatus] = statuses;
    check(
      statuses.length === 2 &&
        peerStatus?.userId === batch.requestBody[1] &&
        peerStatus.status === "dnd" &&
        peerStatus.manual === true &&
        peerStatus.lastActivityAt === 1700000000123 &&
        peerStatus.dndEndTime === 1700003600 &&
        selfStatus?.userId === userId &&
        selfStatus.status === "offline" &&
        selfStatus.dndEndTime === 0,
      "generated-presence-batch",
    );
    await fixtureStep("update-own-presence-sdk", () =>
      checkOwnStatusWrite(signed, userId),
    );
    await fixtureStep("observe-account-presence", () =>
      checkObservedPresence(accountPrefix, userId, observed),
    );
    const unsignedBatch = await rejected(anonymousUser.getUsersByIdsRaw(batch));
    check(
      unsignedBatch instanceof ResponseError &&
        unsignedBatch.response.status === 401 &&
        (await unsignedBatch.response.json()).message === "session required",
      "generated-user-batch-auth",
    );
    const rawText = await root.fetchApi(`${root.basePath}/api/v4/users/ids`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "X-Test-Case": "text",
      },
      body: '\ufeff ["Привет 👋"]\n',
    });
    check(rawText.status === 204 && rawText.body === null, "native-utf8-body");
    const user = await (await users.getUserRaw({ userId })).value();
    check(
      user.id === userId &&
        user.firstName === "Ada" &&
        user.username === "fixture",
      "generated-user",
    );
    await fixtureStep("signed-channel-discoverability", async () => {
      const api = new ChannelsApi(signed);
      const channelId = "j".repeat(26);
      const channel = await api.getChannel({ channelId });
      check(
        channel.id === channelId && channel.discoverable === false,
        "generated-discoverable-channel",
      );
    });
    await fixtureStep("signed-own-channel-join-request", async () => {
      const api = new ChannelsApi(signed);
      const target = { channelId: "q".repeat(26) };
      if (
        (await accountPrefix.readOwnChannelJoinRequest(target.channelId)) !==
        null
      )
        throw Error("signed empty own channel join request");
      const request = await accountPrefix.submitOwnChannelJoinRequest(
        target.channelId,
        "Fixture request",
      );
      const current = await accountPrefix.readOwnChannelJoinRequest(
        target.channelId,
      );
      const withdrawn = await accountPrefix.withdrawOwnChannelJoinRequest(
        target.channelId,
      );
      if (
        request.kind !== "pending" ||
        request.request.userId !== "Abc01234567890123456789012" ||
        current?.id !== request.request.id ||
        current.status !== "pending" ||
        current.channelId !== target.channelId ||
        current.message !== "Fixture request" ||
        withdrawn.kind !== "withdrawn" ||
        withdrawn.request.id !== current.id ||
        withdrawn.request.message !== ""
      )
        throw Error("signed own channel join request lifecycle");
      for (const [read, status, empty] of [
        [() => api.getMyChannelJoinRequest(target), 404, true],
        [() => api.withdrawMyChannelJoinRequest(target), 404, false],
        [
          () => api.getMyChannelJoinRequest({ channelId: "b".repeat(26) }),
          404,
          false,
        ],
        [
          () => api.getMyChannelJoinRequest({ channelId: "f".repeat(26) }),
          403,
          false,
        ],
      ] as const) {
        try {
          await read();
        } catch (error) {
          if (
            !(error instanceof ResponseError) ||
            error.response.status !== status
          )
            throw error;
          const body = await error.response.text();
          if (
            empty
              ? body !== ""
              : body !== JSON.stringify({ status_code: status })
          )
            throw Error(
              "signed HTTP error body disagrees with the operation contract",
            );
          continue;
        }
        throw Error("expected a signed request error");
      }
    });
    const rootSession = new Configuration(accountRoot);
    await checkTeamLoadOwnership(accountPrefix.rid, accountRoot.rid);
    check(
      (await accountPrefix.readJoinedTeams()) === null,
      "cold-team-directory",
    );
    const cold = await accountPrefix.readWorkspaceSettings();
    check(
      cold.preferences === null && cold.server === null,
      "cold-workspace-settings",
    );
    check(await accountPrefix.refreshJoinedTeams(), "team-directory-published");
    await androidFixtureStep("workspace-settings", () =>
      checkWorkspaceSettings(accountPrefix, accountRoot, userId, observed),
    );
    await androidFixtureStep("original-acquisition", () =>
      checkOriginalAcquisition(root.basePath, userId),
    );
    await fixtureStep("custom-emoji-catalog", () =>
      checkCustomEmojiCatalog(accountPrefix, accountRoot, userId),
    );
    await fixtureStep("own-presence-indicator", () =>
      withVisibleTestWindow(() =>
        checkOwnPresenceIndicator(accountPrefix, userId),
      ),
    );
    // The account responses below retire this disposable second login.
    await androidFixtureStep("open-channel-events", () =>
      checkOpenChannelEvents(`${prefixed.basePath}/secondary`, observed),
    );
    await androidFixtureStep("account-responses", () =>
      checkAccountResponses(accountPrefix, userId, observed),
    );
    await androidFixtureStep("channel-refresh", () =>
      checkChannelRefresh(accountPrefix, observed, userId),
    );
    await androidFixtureStep("timeline-commits", () =>
      withVisibleTestWindow(() => checkOpenTimelineCommits(accountPrefix)),
    );
    await androidFixtureStep("unread-thread", () =>
      checkUnreadThread(accountPrefix, userId),
    );
    await androidFixtureStep("post-reactions", () =>
      checkPostReactions(accountRoot, accountPrefix),
    );
    await androidFixtureStep("team-reads", () =>
      checkTeamReads(accountRoot, accountPrefix),
    );
    const prepared = await resolveComposerSubmission(
      { message: "-:fixture+wave:", hasAttachments: false, scheduled: false },
      accountPrefix,
    );
    check(
      prepared.kind === "reaction" &&
        prepared.emoji === "fixture+wave" &&
        prepared.action === "remove",
      "resolve custom emoji for the signed account",
    );
    const customEmoji = await accountPrefix.readCustomEmoji("fixture+wave");
    check(
      customEmoji.kind === "found" &&
        customEmoji.emoji.name === "fixture+wave" &&
        customEmoji.emoji.id === "e".repeat(26),
      "account custom emoji",
    );
    await androidFixtureStep("draft-writes", () =>
      checkDraftWrites(accountPrefix, accountRoot, userId),
    );
    await fixtureStep("signed-command-suggestions", () =>
      checkCommandSuggestions(accountPrefix, teamId, observed),
    );
    await androidFixtureStep("post-submissions", () =>
      checkSubmissions(accountPrefix, accountRoot, userId, observed),
    );
    await fixtureStep("file-submissions", () =>
      checkFileSubmissions(accountPrefix, userId, observed),
    );
    const cached = await accountPrefix.readJoinedTeams();
    check(
      cached?.teams[0]?.id === "Team0123456789012345678901" &&
        cached.teams[0].displayName === "Fixture Team" &&
        cached.teams[0].groupConstrained === true &&
        cached.selectedTeam === "Team0123456789012345678901",
      "cached-team-names",
    );
    check(
      await accountPrefix.selectJoinedTeam(cached.teams[0].id),
      "select-joined-team",
    );
    const directory = await accountPrefix.readAccountDirectory();
    check(
      directory.teams.length === 1 &&
        directory.teams[0]?.team.name === "fixture" &&
        directory.teams[0]?.membership.schemeGuest === true &&
        directory.preferences[0]?.value === "false",
      "account-navigation-directory",
    );
    const teamDirectory = await accountPrefix.readTeamDirectory(
      "Team0123456789012345678901",
    );
    const [row] = teamDirectory.channels;
    check(
      row?.channel.name === "town-square" &&
        row.channel.lastRootPostAt === 300 &&
        row.membership.mentionCountRoot === 2 &&
        teamDirectory.categories[0]?.type === "managed" &&
        teamDirectory.categories[0]?.channelIds?.[0] === row.channel.id,
      "team-navigation-directory",
    );
    const channelId = "c".repeat(26);
    check(
      (await accountPrefix.readOwnChannelMembership(teamId, channelId)) ===
        "member" &&
        (await accountPrefix.readOwnChannelMembership(
          teamId,
          "q".repeat(26),
        )) === "absent",
      "read-own-channel-membership",
    );
    const directoryUser = "a".repeat(26);
    for (const query of [
      { kind: "search", term: " @Анна " },
      { kind: "page", page: 2 },
    ] as const) {
      const result = await accountPrefix.readConversationRecipients(
        teamId,
        query,
      );
      check(
        result.nextPage === null &&
          result.profiles.length === 1 &&
          result.profiles[0].id === directoryUser &&
          result.profiles[0].firstName === "Анна" &&
          result.profiles[0].deleteAt === 0,
        "account reads scoped recipients",
      );
    }
    const recipientCache = await accountPrefix.readSavedProfiles({
      ids: [directoryUser],
      usernames: ["anna"],
    });
    check(
      !Object.hasOwn(recipientCache.profiles, directoryUser) &&
        !Object.hasOwn(recipientCache.usernames, "anna"),
      "recipient lookup does not populate history profiles",
    );
    const localRecipients: string[] = [];
    const federated = accountPrefix.readConversationRecipients(
      teamId,
      { kind: "search", term: "federated" },
      undefined,
      (page) => {
        localRecipients.push(...page.profiles.map((person) => person.id));
      },
    );
    await observed("received", "remote-recipient");
    check(
      localRecipients.join() === userId,
      "local recipient precedes remote confirmation",
    );
    await observed("release-remote-recipient", "remote-recipient");
    check(
      (await federated).profiles.map((person) => person.id).join() ===
        ["r".repeat(26), userId].join(),
      "confirmed remote recipient in original order, excluding false and 404",
    );
    const rootRecipients = await accountRoot.readConversationRecipients(
      teamId,
      { kind: "search", term: "federated" },
    );
    check(
      rootRecipients.profiles.map((person) => person.id).join() === userId,
      "a second signed installation has its own recipient policy",
    );
    const changeSearch = new AbortController();
    const replacedSearch = rejected(
      accountPrefix.readConversationRecipients(
        teamId,
        { kind: "search", term: "federated-hold" },
        changeSearch.signal,
      ),
    );
    await observed("received", "remote-recipient-cancel");
    const searchChanged = new Error("search changed");
    changeSearch.abort(searchChanged);
    const replacement = await accountPrefix.readConversationRecipients(teamId, {
      kind: "search",
      term: "federated-replacement",
    });
    check(
      (await replacedSearch) === searchChanged &&
        replacement.profiles.map((person) => person.id).join() === userId,
      "new search owns its results after cancellation",
    );
    await observed("closed", "remote-recipient-cancel");
    const expired = await rejected(
      accountPrefix.readConversationRecipients(teamId, {
        kind: "search",
        term: "federated-expired",
      }),
    );
    check(
      expired instanceof ResponseError && expired.response.status === 401,
      "capability 401 rejects the full recipient read",
    );
    const recipientPage = await users.getUsers({
      page: 1,
      perPage: 20,
      inTeam: teamId,
      active: true,
    });
    const recipientSearch = await users.searchUsers({
      searchUsersRequest: {
        term: "ан",
        teamId,
        allowInactive: false,
        limit: 12,
      },
    });
    for (const profiles of [recipientPage, recipientSearch]) {
      check(
        profiles.length === 1 &&
          profiles[0].id === userId &&
          profiles[0].username === "anna" &&
          profiles[0].firstName === "Анна",
        "signed visible recipients",
      );
    }
    for (const request of [
      () => anonymousUser.getUsers({ page: 0 }),
      () => anonymousUser.searchUsers({ searchUsersRequest: { term: "ан" } }),
    ]) {
      const denied = await rejected(request());
      check(
        denied instanceof FetchError &&
          denied.cause instanceof TypeError &&
          denied.cause.cause === "operation_denied",
        "recipient-directory-denied-before-dispatch",
      );
    }
    const teamMembership = { kind: "team" as const, id: teamId };
    for (const change of ["join", "leave"] as const) {
      const result = await accountPrefix.changeOwnMembership(
        teamMembership,
        change,
      );
      check(result.kind === "applied", `signed-team-membership-${change}`);
    }

    await checkCollectionRemoval(accountPrefix, channelId);
    const term = "from:fixture Привет";
    check(
      await accountPrefix.rememberTeamSearch(teamId, term),
      "remember-team-search",
    );
    check(
      await accountPrefix.rememberTeamSearch(teamId, "releases"),
      "remember-second-team-search",
    );
    check(
      await accountPrefix.rememberTeamSearch(teamId, term),
      "repeat-team-search",
    );
    const recent = await accountPrefix.readRecentTeamSearches(teamId);
    check(
      recent.length === 2 && recent[0] === term && recent[1] === "releases",
      "team-search-recency",
    );
    check(
      !(await accountRoot.rememberTeamSearch(teamId, "other installation")),
      "unknown-team-search",
    );
    check(
      (await accountRoot.readRecentTeamSearches(teamId)).length === 0,
      "team-search-installation-isolation",
    );
    await accountPrefix.forgetTeamSearch(teamId, "releases");
    const command = await accountPrefix.executeServerCommand(
      { channelId, teamId, rootId: "r".repeat(26) },
      "/RELEASE  —Status  ",
    );
    check(
      command.kind === "executed" &&
        command.response.responseType === "ephemeral" &&
        command.response.text === "Fixture status",
      "account-server-command",
    );

    const commandThread = { channelId, teamId, rootId: "k".repeat(26) };
    const localCommand = await accountPrefix.saveDraft({
      ...commandThread,
      expectedRevision: null,
      message: "/RELEASE  —Saved  ",
    });
    const commandRevision = localCommand.draft.revision;
    check(
      localCommand.kind === "saved" && commandRevision,
      "saved-command-local-draft",
    );
    const commandOutcomes = await Promise.all(
      [1, 2].map(() =>
        accountPrefix.submitDraftCommand(commandThread, commandRevision),
      ),
    );
    check(
      commandOutcomes.some(
        (s) =>
          s.kind === "answered" &&
          s.settlement === "saved" &&
          s.result.kind === "executed" &&
          s.result.response.text === "Fixture status",
      ) && commandOutcomes.some((s) => s.kind === "conflict"),
      "saved-command-single-request",
    );
    const afterCommand = await accountPrefix.readDraft(commandThread);
    check(
      afterCommand.message === "" && afterCommand.clearedBySubmission,
      "saved-command-cleared",
    );

    const broadcast = await readPostMentionDecision(
      accountPrefix,
      { id: channelId, groupConstrained: true },
      { id: teamId, groupConstrained: true },
      composerPostMentions("Ready @here and @release-qa"),
      {
        confirmNotifications: true,
        maxNotificationsPerChannel: 100n,
        canMentionChannel: true,
        canMentionGroups: true,
        ldapGroups: true,
        customGroups: false,
      },
    );
    check(
      broadcast.kind === "ready" &&
        broadcast.confirmation?.kind === "here" &&
        broadcast.confirmation.members === 29 &&
        broadcast.confirmation.timezones === 2 &&
        broadcast.suppression === null,
      "account-broadcast-confirmation",
    );
    const audience = await readGroupMentionAudience(
      accountPrefix,
      { id: channelId, groupConstrained: true },
      { id: teamId, groupConstrained: true },
      ["release-qa."],
      {
        ldapGroups: true,
        customGroups: false,
        canMentionGroups: true,
        confirmNotifications: true,
      },
    );
    check(
      audience.kind === "ready" &&
        audience.groups.length === 1 &&
        audience.groups[0]?.handle === "release-qa" &&
        audience.groups[0].members === 3 &&
        audience.groups[0].timezones === 2,
      "account-scoped-group-audience",
    );

    check(
      (await accountPrefix.readTeamSidebar(teamId)) === null,
      "cold-channel-catalog",
    );
    check(
      !(await accountRoot.refreshTeamSidebar(teamId)),
      "unknown-team-requested-sidebar",
    );
    const cancelled = await invoke<number>("begin_sidebar_load", {
      rid: accountPrefix.rid,
      teamId,
    });
    const ticket = { rid: accountPrefix.rid, load: cancelled };
    const cancel = () => invoke("cancel_sidebar_load", ticket);
    await cancel();
    check(
      (await rejected(
        invoke("store_team_sidebar", {
          ...ticket,
          data: { channels: [], categories: [] },
        }),
      )) === "unknown_directory_load",
      "cancelled-sidebar-publication",
    );
    check(
      (await rejected(cancel())) === "unknown_directory_load",
      "repeated-sidebar-cancellation",
    );
    const stale = await invoke<number>("begin_sidebar_load", {
      rid: accountPrefix.rid,
      teamId,
    });
    const fresh = await invoke<number>("begin_sidebar_load", {
      rid: accountPrefix.rid,
      teamId,
    });
    const publish = (rid: number, load: number, data: unknown) =>
      invoke<boolean>("store_team_sidebar", { rid, load, data });
    check(
      !(await publish(accountPrefix.rid, stale, {
        channels: [],
        categories: [],
      })),
      "stale-channel-catalog",
    );
    check(
      (await rejected(publish(accountRoot.rid, fresh, {}))) ===
        "unknown_directory_load",
      "foreign-channel-catalog",
    );
    check(
      (await rejected(publish(accountPrefix.rid, fresh, {}))) ===
        "invalid_directory",
      "invalid-channel-catalog",
    );
    check(
      (await rejected(publish(accountPrefix.rid, fresh, {}))) ===
        "unknown_directory_load",
      "reused-channel-catalog",
    );
    check(
      await accountPrefix.refreshTeamSidebar(teamId),
      "publish-channel-catalog",
    );
    await checkMembershipChanges(accountPrefix, teamId, userId);
    await fixtureStep("draft-collection", () =>
      checkDraftCollection(
        accountPrefix,
        accountRoot,
        teamId,
        userId,
        observed,
      ),
    );
    await fixtureStep("signed-post-acknowledgements", () =>
      checkPostAcknowledgements(accountPrefix, userId),
    );
    await fixtureStep("signed-stored-post-acknowledgements", () =>
      checkStoredPostAcknowledgements(
        accountPrefix,
        () => openAccountRestConnection(accountPrefix.basePath, userId),
        observed,
      ),
    );
    await fixtureStep("signed-stored-post-reminders", () =>
      checkStoredPostReminders(
        accountPrefix,
        accountRoot,
        () => openAccountRestConnection(accountPrefix.basePath, userId),
        () => observed("reminder-history-complete", ""),
      ),
    );
    await fixtureStep("signed-post-reminder", () =>
      checkPostReminder(
        accountRoot,
        accountPrefix,
        userId,
        openAccountRestConnection,
        observed,
      ),
    );
    await fixtureStep("signed-scheduled-posts", () =>
      checkScheduledPosts(accountPrefix, true),
    );
    await fixtureStep("signed-schedule-attempt", () =>
      checkScheduleAttempt(
        openAccountRestConnection,
        prefixed.basePath,
        userId,
        observed,
      ),
    );
    await fixtureStep("signed-stored-schedule", async () => {
      await checkStoredSchedule(origin, userId, observed);
      await checkRetainedSchedule(origin, userId);
    });
    await fixtureStep("signed-open-schedule", () =>
      withVisibleTestWindow(() => checkOpenSchedule(origin, userId, observed)),
    );
    await fixtureStep("signed-open-working-drafts", () =>
      withVisibleTestWindow(() =>
        checkOpenWorkingDrafts(origin, userId, observed),
      ),
    );
    await fixtureStep("signed-synced-drafts", () =>
      withVisibleTestWindow(() =>
        checkSyncedDrafts(`${origin}/synced-drafts`, userId, observed),
      ),
    );
    await fixtureStep("own-draft-events", () =>
      withVisibleTestWindow(() =>
        checkOwnDraftEvents(origin, userId, "b".repeat(26)),
      ),
    );
    await fixtureStep("own-reminder-receipts", () =>
      withVisibleTestWindow(() => checkOwnReminderReceipts(origin, userId)),
    );
    await fixtureStep("stored-synced-drafts", () =>
      checkStoredSyncedDrafts(`${origin}/synced-drafts`, userId, observed),
    );
    await checkRoleStorage(accountPrefix, accountRoot, userId);
    check(
      await accountPrefix.selectSidebarChannel(teamId, channelId),
      "select-saved-room",
    );
    const groupId = "g".repeat(26);
    check(
      (await accountPrefix.reopenKnownConversation(teamId, groupId)) ===
        "confirmed",
      "reopen-known-group-on-server",
    );
    check(
      await accountPrefix.refreshJoinedTeams(),
      "publish-updated-conversation-preferences",
    );
    const settingsAfterOpen = (await accountPrefix.readWorkspaceSettings())
      .preferences;
    check(
      settingsAfterOpen?.groupShown[groupId] === true &&
        settingsAfterOpen.viewTimes[groupId] > 0 &&
        (await accountPrefix.reopenKnownConversation(teamId, groupId)) ===
          "alreadyShown",
      "known-group-visible-without-a-second-put",
    );
    await fixtureStep("close-known-conversation", () =>
      checkCloseKnownConversation(
        accountPrefix,
        userId,
        teamId,
        groupId,
        observed,
      ),
    );
    await fixtureStep("read-known-conversation-visibility", () =>
      checkConversationVisibility(
        accountPrefix,
        userId,
        teamId,
        groupId,
        channelId,
        observed,
      ),
    );
    await fixtureStep("stored-conversation-visibility", () =>
      checkStoredConversationVisibility(
        accountPrefix,
        userId,
        teamId,
        groupId,
        observed,
      ),
    );
    const catalog = await accountPrefix.readTeamSidebar(teamId);
    check(
      catalog?.selectedChannel === channelId &&
        catalog.data.channels[0]?.lastRootPostAt === 300 &&
        catalog.data.channels[0]?.createAt === 90 &&
        catalog.data.channels[0]?.groupConstrained === true &&
        catalog.data.categories[0]?.channelIds[0] === channelId,
      "read-channel-catalog",
    );
    check(
      (
        await accountPrefix.refreshChannelHistory({
          kind: "latest",
          channelId,
          collapsedThreads: true,
        })
      ).kind === "applied",
      "save-workspace-history",
    );
    await fixtureStep("own-membership-events", () =>
      withVisibleTestWindow(() => checkOwnMembershipEvents(accountPrefix)),
    );
    await checkChannelHistory(rootSession, signed, new Configuration(root));
    await checkPostContext(rootSession, signed);
    const postId = "p".repeat(26),
      fileId = "f".repeat(26);
    const postAnchor = await accountPrefix.readPostAnchor(postId);
    const fileAnchor = await accountPrefix.readFileAnchor(fileId);
    const fromChannel = await accountPrefix.readChannelFile(channelId, fileId);
    check(
      fromChannel.file.id === fileId &&
        fromChannel.file.name === "fixture.txt" &&
        fromChannel.postId === fileAnchor.postId,
      "single signed channel file",
    );
    const fileDetails = await accountPrefix.readPostFiles(
      channelId,
      "j".repeat(26),
    );
    const deniedFiles = await rejected(
      accountPrefix.readPostFiles(channelId, postId),
    );
    check(
      deniedFiles instanceof ResponseError &&
        deniedFiles.response.status === 403 &&
        (await deniedFiles.response.json()).id ===
          "api.file.get_file.abac_denied.app_error" &&
        fileDetails.length === 2 &&
        fileDetails[0]?.id === "1".repeat(26) &&
        fileDetails[0].name === "zebra.txt" &&
        fileDetails[1]?.id === "2".repeat(26) &&
        fileDetails[1].name === "apple.txt",
      "account-post-files",
    );
    check(
      postAnchor.postId === postId &&
        postAnchor.channelId === channelId &&
        postAnchor.rootId === "r".repeat(26) &&
        postAnchor.post?.id === postId &&
        postAnchor.post.editAt === 1250 &&
        postAnchor.post.isPinned &&
        postAnchor.post.attachments?.redactedFileCount === 2 &&
        postAnchor.post.attachments.fileIds?.length === 0 &&
        postAnchor.post.attachments.files === undefined &&
        fileAnchor.fileId === fileId &&
        fileAnchor.channelId === channelId &&
        fileAnchor.postId === postId,
      "account-message-anchors",
    );
    const { target, joined } = await openPostNavigation(
      accountPrefix,
      { kind: "file", id: fileId },
      teamId,
      async () => {
        throw Error("An existing DM unexpectedly requested membership");
      },
    ).open();
    check(
      joined.length === 0 &&
        target.kind === "ready" &&
        target.teamId === teamId &&
        target.channelId === channelId &&
        target.rootId === "r".repeat(26) &&
        target.postId === postId &&
        target.post.id === target.postId &&
        target.post.channelId === target.channelId &&
        target.post.rootId === target.rootId &&
        target.post.userId === "u".repeat(26) &&
        target.post.createAt === 1100 &&
        target.post.message === "Later reply",
      "inspect-file-post-destination",
    );
    const contentFiles = new FilesApi(signed);
    for (const method of [
      "getFileRaw",
      "getFileThumbnailRaw",
      "getFilePreviewRaw",
    ] as const) {
      const denied = await rejected(
        contentFiles[method]({ fileId: "f".repeat(26) }),
      );
      check(
        denied instanceof FetchError &&
          denied.cause instanceof TypeError &&
          denied.cause.cause === "operation_denied",
        `native-only-${method}`,
      );
    }
    const threads = new ThreadsApi(signed);
    const follow = { userId: "me", teamId, threadId: postId };
    check(
      (await threads.startFollowingThread(follow)).status === "OK",
      "signed thread follow",
    );
    check(
      (await threads.stopFollowingThread(follow)).status === "OK",
      "signed thread unfollow",
    );
    await checkThreadList(threads, teamId, channelId, userId);
    await checkAccountThreadList(accountPrefix, teamId, channelId, userId);
    await accountPrefix.setThreadFollowing(
      teamId,
      { id: postId, rootId: null },
      true,
    );
    await accountPrefix.setThreadFollowing(
      teamId,
      { id: "r".repeat(26), rootId: postId },
      false,
    );
    const guestThreads = new ThreadsApi(new Configuration(prefixed));
    const timestamp = 1700000000123;
    await checkAccountThreadReadState(accountPrefix, teamId, postId, timestamp);
    await checkThreadInbox(accountPrefix, teamId, postId, timestamp);
    const readThread = await threads.updateThreadReadForUser({
      ...follow,
      timestamp,
    });
    check(
      readThread.id === postId &&
        readThread.post?.id === postId &&
        readThread.lastViewedAt === timestamp &&
        readThread.unreadReplies === 3 &&
        readThread.unreadMentions === 2,
      "signed single thread read",
    );
    check(
      (await threads.updateThreadsReadForUser({ userId: "me", teamId }))
        .status === "OK",
      "signed team thread read",
    );
    const unreadScope = { ...follow, postId: "w".repeat(26) };
    for (const [selected, boundary, replies, mentions] of [
      [unreadScope.postId, timestamp - 1, 1, 1],
      [postId, timestamp - 2, 3, 2],
    ] as const) {
      const response = await threads.setThreadUnreadByPostIdRaw({
        ...follow,
        postId: selected,
      });
      const unread = await response.value();
      check(
        response.raw.status === 200 &&
          unread.id === postId &&
          unread.post?.id === postId &&
          unread.lastViewedAt === boundary &&
          unread.unreadReplies === replies &&
          unread.unreadMentions === mentions,
        "signed thread unread from a selected post",
      );
    }
    await fixtureStep("observe-followed-thread", async () => {
      for (const extended of [false, true]) {
        const response = await threads.getUserThreadRaw({
          ...follow,
          extended,
        });
        const state = await response.value();
        check(
          response.raw.status === 200 &&
            state.id === postId &&
            state.post?.id === postId &&
            state.post.channelId === channelId &&
            state.post.message === "Observed root" &&
            state.lastViewedAt === timestamp - 2 &&
            state.unreadReplies === 3 &&
            state.unreadMentions === 2 &&
            state.participants?.length === 1 &&
            state.participants[0].id === userId &&
            state.participants[0].username ===
              (extended ? "fixture" : undefined),
          "signed thread observation",
        );
      }
      const missing = await rejected(
        threads.getUserThread({ ...follow, threadId: "z".repeat(26) }),
      );
      check(
        missing instanceof ResponseError &&
          missing.response.status === 404 &&
          (await missing.response.json()).id ===
            "app.user.get_threads_for_user.not_found",
        "thread observation preserves 404",
      );
      for (const request of [
        () => guestThreads.getUserThread(follow),
        () => threads.getUserThread({ ...follow, userId }),
        () => threads.getUserThread({ ...follow, teamId: "short" }),
        () => threads.getUserThread({ ...follow, threadId: "short" }),
        () => threads.getUserThread(follow, { method: "PUT" }),
      ]) {
        const denied = await rejected(request());
        check(
          denied instanceof FetchError &&
            denied.cause instanceof TypeError &&
            denied.cause.cause === "operation_denied",
          "thread observation denied before dispatch",
        );
      }
      await checkAbort("observe-thread", (overrides) =>
        threads.getUserThreadRaw(follow, overrides),
      );
    });
    await fixtureStep("observe-account-thread", async () => {
      const target = { teamId, channelId, rootId: postId };
      for (const scope of [
        target,
        { teamId, channelId: "d".repeat(26), rootId: "b".repeat(26) },
      ]) {
        const state = await accountPrefix.readFollowedThreadState(scope);
        check(
          state.id === scope.rootId &&
            state.following === true &&
            state.lastViewedAt === timestamp - 2 &&
            state.unreadReplies === 3 &&
            state.unreadMentions === 2,
          "account thread observation",
        );
      }
      const missing = await rejected(
        accountPrefix.readFollowedThreadState({
          ...target,
          rootId: "z".repeat(26),
        }),
      );
      check(
        missing instanceof ResponseError &&
          missing.response.status === 404 &&
          (await missing.response.json()).id ===
            "app.user.get_threads_for_user.not_found",
        "account thread observation preserves 404",
      );
      const stop = new AbortController();
      const held = rejected(
        accountPrefix.readFollowedThreadState(
          { ...target, rootId: "h".repeat(26) },
          stop.signal,
        ),
      );
      await Promise.race([
        observed("received", "observe-account-thread-body"),
        held.then(() => {
          throw Error("account observation ended before reaching server");
        }),
      ]);
      stop.abort(new Error("Left observed thread"));
      await held;
      await observed("closed", "observe-account-thread-body");
    });
    for (const request of [
      () => guestThreads.setThreadUnreadByPostId(unreadScope),
      () => threads.setThreadUnreadByPostId({ ...unreadScope, userId }),
      () =>
        threads.setThreadUnreadByPostId({ ...unreadScope, postId: "short" }),
      () =>
        threads.setThreadUnreadByPostId(unreadScope, {
          headers: { "Content-Type": "application/json" },
          body: "{}",
        }),
      () => guestThreads.updateThreadReadForUser({ ...follow, timestamp }),
      () => guestThreads.updateThreadsReadForUser({ userId: "me", teamId }),
      () => threads.updateThreadReadForUser({ ...follow, timestamp: 1.5 }),
      () =>
        threads.updateThreadsReadForUser({ userId: "b".repeat(26), teamId }),
      () => guestThreads.startFollowingThread(follow),
      () => threads.stopFollowingThread({ ...follow, userId: "b".repeat(26) }),
      () => threads.startFollowingThread({ ...follow, threadId: "short" }),
    ]) {
      const denied = await rejected(request());
      check(
        denied instanceof FetchError &&
          denied.cause instanceof TypeError &&
          denied.cause.cause === "operation_denied",
        "thread-mutation-denied-before-dispatch",
      );
    }
    const categoryApi = new ChannelsApi(signed);
    const direct = await categoryApi.createDirectChannelRaw({
      requestBody: [userId],
    });
    const group = await categoryApi.createGroupChannelRaw({
      requestBody: ["x".repeat(26), "y".repeat(26)],
    });
    const ownConversation = await direct.value();
    const groupConversation = await group.value();
    check(
      direct.raw.status === 201 &&
        ownConversation.id === "d".repeat(26) &&
        ownConversation.type === "D" &&
        ownConversation.teamId === "",
      "signed self conversation",
    );
    check(
      group.raw.status === 201 &&
        groupConversation.id === "g".repeat(26) &&
        groupConversation.type === "G" &&
        groupConversation.teamId === "",
      "signed group conversation",
    );
    const ownDirect = await accountPrefix.openRecipientConversation([
      "x".repeat(26),
    ]);
    const ownGroup = await accountPrefix.openRecipientConversation([
      "x".repeat(26),
      "y".repeat(26),
    ]);
    check(
      ownDirect.kind === "applied" &&
        ownDirect.channelKind === "D" &&
        ownDirect.channelId === "d".repeat(26),
      "account confirms direct recipient",
    );
    check(
      ownGroup.kind === "applied" &&
        ownGroup.channelKind === "G" &&
        ownGroup.channelId === "g".repeat(26),
      "account confirms group recipients",
    );
    const unsignedConversations = new ChannelsApi(new Configuration(prefixed));
    for (const request of [
      () =>
        unsignedConversations.createDirectChannel({ requestBody: [userId] }),
      () =>
        unsignedConversations.createGroupChannel({
          requestBody: ["x".repeat(26), "y".repeat(26)],
        }),
    ]) {
      const denied = await rejected(request());
      check(
        denied instanceof FetchError &&
          denied.cause instanceof TypeError &&
          denied.cause.cause === "operation_denied",
        "conversation-denied-before-dispatch",
      );
    }
    const categoryOwner = "Abc01234567890123456789012";
    const categoryId = `direct_messages_${categoryOwner.toLowerCase()}_${teamId.toLowerCase()}`;
    const categoryScope = { userId: "me", teamId };
    const collapsedCategory =
      await categoryApi.updateSidebarCategoryForTeamForUser({
        ...categoryScope,
        categoryId,
        sidebarCategoryWithChannels: {
          id: categoryId,
          userId: categoryOwner,
          teamId,
          type: "direct_messages",
          channelIds: [channelId],
          collapsed: true,
        },
      });
    check(
      collapsedCategory.id === categoryId &&
        collapsedCategory.collapsed === true &&
        collapsedCategory.channelIds?.[0] === channelId,
      "signed sidebar category with channels",
    );
    await fixtureStep("account-sidebar-categories", async () => {
      const created = await accountPrefix.createCustomCategory(
        teamId,
        "Launch",
        [channelId],
      );
      check(
        created.id === "m".repeat(26) && created.channelIds[0] === channelId,
        "signed personal category creation",
      );
      const changed = await accountPrefix.updateSidebarCategory(
        teamId,
        created.id,
        {
          field: "displayName",
          value: "Updated launch",
        },
      );
      check(
        changed.displayName === "Updated launch" &&
          changed.muted &&
          changed.channelIds.join(",") ===
            [channelId, "z".repeat(26)].join(","),
        "signed category edit preserves a channel absent from the visible directory",
      );
      await accountPrefix.moveSidebarChannels(
        teamId,
        created.id,
        ["x".repeat(26)],
        { after: channelId },
      );
      const sourceCategory = "n".repeat(26);
      const order = await accountPrefix.moveSidebarCategory(
        teamId,
        created.id,
        sourceCategory,
      );
      check(
        order.join(",") === [sourceCategory, created.id].join(","),
        "signed personal category order",
      );
      await accountPrefix.removeCustomCategory(teamId, created.id);
    });
    for (const request of [
      () => guestThreads.getUserThreads({ userId: "me", teamId }),
      () => threads.getUserThreads({ userId: "b".repeat(26), teamId }),
      () => threads.getUserThreads({ userId: "me", teamId: "short" }),
    ]) {
      const denied = await rejected(request());
      check(
        denied instanceof FetchError &&
          denied.cause instanceof TypeError &&
          denied.cause.cause === "operation_denied",
        "thread-list-denied-before-dispatch",
      );
    }
    await fixtureStep("post-mutations", () =>
      checkPostMutations(rootSession, signed, channelId, accountPrefix, userId),
    );
    await checkConnectServer(origin);
    const profile = await inspectInstallation(
      `${prefixed.basePath.slice("https://".length)}/`,
      new AbortController().signal,
    );
    check(
      profile.serverUrl === prefixed.basePath &&
        profile.version === "10.10.1" &&
        profile.siteName === "Fixture" &&
        profile.ssoProviders.join(",") === "gitlab" &&
        profile.passwordIdentifiers.length === 0 &&
        !profile.guestMagicLink,
      "generated-installation-profile",
    );
    check(
      (await api.getPing(query, scenario("unhealthy"))).status === "UNHEALTHY",
      "generated-unhealthy",
    );
    const http = await rejected(api.getPing(query, scenario("error")));
    check(
      http instanceof ResponseError && http.response.status === 503,
      "generated-http-error",
    );
    check(
      (await http.response.json()).message === "unavailable",
      "generated-error-body",
    );
    const redirect = await rejected(api.getPing(query, scenario("redirect")));
    check(
      redirect instanceof FetchError &&
        redirect.cause instanceof TypeError &&
        redirect.cause.cause === "redirect",
      "generated-redirect",
    );
    const tls = await rejected(
      new SystemApi(new Configuration(foreign)).getPing(query),
    );
    check(
      tls instanceof FetchError &&
        tls.cause instanceof TypeError &&
        tls.cause.cause === "network",
      "generated-tls",
    );

    await checkAbort("ping", (init) => api.getPingRaw(query, init));
    await checkAbort("batch", (init) => users.getUsersByIdsRaw(batch, init));
    await fixtureStep("sidebar-display-settings", () =>
      checkSidebarDisplaySettings(accountPrefix, userId, observed),
    );
  } finally {
    await fixtureStep("close-generated-connections", () =>
      Promise.all([
        accountRoot.close(),
        accountPrefix.close(),
        root.close(),
        prefixed.close(),
        control.close(),
        foreign.close(),
      ]),
    );
  }
}
