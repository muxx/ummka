import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import { ConversationVisibilityError } from "../../src/mattermost/stored-conversation-visibility.ts";
import { FetchError, ResponseError } from "../../vendor/mattermost/index.js";

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;

export async function checkConversationVisibility(
  account: Account,
  userId: string,
  teamId: string,
  groupId: string,
  ordinaryId: string,
  observed: (step: string, name: string) => Promise<void>,
) {
  const directId = "d".repeat(26);
  const privateId = "v".repeat(26);
  const read = (channelId: string, signal?: AbortSignal) =>
    account.readKnownConversationVisibility(teamId, channelId, signal);
  const storage = async () =>
    JSON.stringify(
      await Promise.all([
        account.readTeamSidebar(teamId),
        account.readWorkspaceSettings().then(({ preferences, server }) => {
          if (!preferences)
            throw Error("Missing initially signed account settings");
          const { directShown: _, groupShown: __, ...policy } = preferences;
          return { policy, server };
        }),
        account.readDraft({ channelId: groupId }),
      ]),
    );
  const before = await storage();
  for (const id of [ordinaryId, privateId, "x".repeat(26)]) {
    if (
      !((await read(id).catch((error: unknown) => error)) instanceof TypeError)
    )
      throw Error("Visibility reached the network for an unsuitable channel");
  }

  if ((await read(directId)) !== "open" || (await read(groupId)) !== "closed")
    throw Error("Visibility did not distinguish the exact D/G values");
  for (const [id, status, code] of [
    [directId, 400, "app.preference.get.app_error"],
    [groupId, 403, "api.context.permissions.app_error"],
  ] as const) {
    const error = await read(id).catch((error: unknown) => error);
    if (!(error instanceof ResponseError) || error.response.status !== status)
      throw Error("Visibility swallowed the signed HTTP error");
    const body = await error.response.json();
    if (body.id !== code || body.status_code !== status)
      throw Error("Visibility changed the signed AppError");
  }
  if (
    !(
      (await read(groupId).catch((error: unknown) => error)) instanceof
      TypeError
    )
  )
    throw Error("Visibility trusted a response with a non-string value");

  const controller = new AbortController();
  const aborted = read(groupId, controller.signal).catch(
    (error: unknown) => error,
  );
  await waitForRead(aborted, observed, "conversation-visibility-abort");
  controller.abort("cancelled");
  await observed("closed", "conversation-visibility-abort");
  if ((await aborted) !== "cancelled")
    throw Error("Visibility delivered an aborted read");

  await checkSignOut(account.basePath, userId, teamId, groupId, observed);
  const neighbor = await openAccountRestConnection(
    new URL("/system-post-check", account.basePath).href,
    "f".repeat(26),
  );
  try {
    const foreign = await neighbor
      .readKnownConversationVisibility(teamId, groupId)
      .catch((error: unknown) => error);
    if (
      !(foreign instanceof TypeError) ||
      foreign.message !== "Expected a known direct or group conversation."
    )
      throw Error("Visibility inherited another account's known conversation");
  } finally {
    await neighbor.close();
  }
  if ((await read(groupId)) !== "closed" || (await storage()) !== before)
    throw Error(
      "Visibility changed unrelated local settings or leaked across connections",
    );
  const settings = await account.readWorkspaceSettings();
  if (
    settings.conversationVisibility?.groupShown[groupId] !== false ||
    settings.preferences?.groupShown[groupId]
  )
    throw Error(
      "The exact D/G read did not publish the shared visibility projection",
    );
}

export async function checkStoredConversationVisibility(
  account: Account,
  userId: string,
  teamId: string,
  groupId: string,
  observed: (step: string, name: string) => Promise<void>,
) {
  const otherWindow = await openAccountRestConnection(account.basePath, userId);
  try {
    const stage = "conversation-visibility-stale";
    const delayed = otherWindow
      .readKnownConversationVisibility(teamId, groupId)
      .catch((error: unknown) => error);
    await waitForRead(delayed, observed, stage);
    for (let pass = 0; pass < 2; pass++) {
      const opening = account.reopenKnownConversation(teamId, groupId);
      if (pass === 0) {
        const timeStage = "conversation-visibility-open-time";
        await waitForRead(opening, observed, timeStage);
        try {
          if (
            (await otherWindow.readKnownConversationVisibility(
              teamId,
              groupId,
            )) !== "closed"
          )
            throw Error(
              "The exact independent read must publish before the open ACK",
            );
        } finally {
          await observed(
            "release-conversation-visibility-open-time",
            timeStage,
          );
        }
      }
      if ((await opening) !== "confirmed")
        throw Error(
          "The closed group could not reopen without a directory refresh",
        );
      if (pass === 0) {
        await observed("release-conversation-visibility-stale", stage);
        const result = await delayed;
        if (
          !(result instanceof ConversationVisibilityError) ||
          result.kind !== "unverified" ||
          !result.rechecked
        )
          throw Error(
            "A delayed signed GET replaced a newer visibility receipt",
          );
      }
      const opened = await otherWindow.readWorkspaceSettings();
      const timestamp = opened.preferences?.viewTimes[groupId];
      if (
        opened.conversationVisibility?.groupShown[groupId] !== true ||
        !timestamp
      )
        throw Error(
          "The confirmed reopen and its time are not visible in another window",
        );
      await observed(
        "check-conversation-visibility-open-time",
        String(timestamp),
      );
      if (
        (await otherWindow.closeKnownConversation(teamId, groupId)) !==
        "confirmed"
      )
        throw Error("The group could not close without a directory refresh");
      const closed = await account.readWorkspaceSettings();
      if (
        closed.conversationVisibility?.groupShown[groupId] !== false ||
        closed.preferences?.groupShown[groupId] ||
        closed.preferences?.viewTimes[groupId] !== timestamp
      )
        throw Error("The saved close was not shared or changed the open time");
    }
    const heldStage = "conversation-visibility-busy";
    const controller = new AbortController();
    const pending = account
      .reopenKnownConversation(teamId, groupId, controller.signal)
      .catch((error: unknown) => error);
    try {
      await waitForRead(pending, observed, heldStage);
      const other = await otherWindow
        .closeKnownConversation(teamId, groupId)
        .catch((error: unknown) => error);
      if (
        !(other instanceof ConversationVisibilityError) ||
        other.kind !== "busy" ||
        other.rechecked
      )
        throw Error(
          "The competing mutation needs a fresh user action before any HTTP request",
        );
      if (
        (await otherWindow.readKnownConversationVisibility(teamId, groupId)) !==
        "open"
      )
        throw Error("A held mutation blocked a signed standalone read");
    } finally {
      controller.abort("cancelled");
    }
    await observed("closed", heldStage);
    if ((await pending) !== "cancelled")
      throw Error(
        "Cancelling the owner must release the visibility reservation",
      );
    if (
      (await otherWindow.closeKnownConversation(teamId, groupId)) !==
      "confirmed"
    )
      throw Error(
        "An explicit retry could not take the key after cancellation",
      );
    if (
      (await account.readWorkspaceSettings()).conversationVisibility
        ?.groupShown[groupId] !== false
    )
      throw Error(
        "The explicit close did not publish to the other account window",
      );
    for (const [channelId, expected, stage] of [
      ["d".repeat(26), "open", "visibility-direct-duplicate-held"],
      [groupId, "closed", "visibility-group-duplicate-held"],
    ] as const) {
      const duplicate = otherWindow
        .readKnownConversationVisibility(teamId, channelId)
        .catch((error: unknown) => error);
      await waitForRead(duplicate, observed, stage);
      try {
        if (
          (await account.readKnownConversationVisibility(teamId, channelId)) !==
          expected
        )
          throw Error("The first matching visibility read did not publish");
      } finally {
        await observed("release-duplicate-visibility", stage);
      }
      const repeated = await duplicate;
      if (repeated !== expected)
        throw Error("The second window did not confirm the same visibility", {
          cause: repeated,
        });
    }
  } finally {
    await otherWindow.close();
  }
}

async function waitForRead(
  pending: Promise<unknown>,
  observed: (step: string, name: string) => Promise<void>,
  stage: string,
) {
  await Promise.race([
    observed("received", stage),
    pending.then(() => {
      throw Error("Visibility settled before cancellation");
    }),
  ]);
}

async function checkSignOut(
  basePath: string,
  userId: string,
  teamId: string,
  groupId: string,
  observed: (step: string, name: string) => Promise<void>,
) {
  const base = new URL("/conversation-visibility", basePath).href;
  const owner = await openAccountRestConnection(base, userId);
  const otherWindow = await openAccountRestConnection(base, userId);
  try {
    if (
      !(await owner.refreshJoinedTeams()) ||
      !(await owner.refreshTeamSidebar(teamId))
    )
      throw Error("Could not persist the test account's known conversation");
    const pending = owner
      .readKnownConversationVisibility(teamId, groupId)
      .catch((error: unknown) => error);
    const stage = "conversation-visibility-signed-out";
    await waitForRead(pending, observed, stage);
    if ((await otherWindow.signOutOnDevice()) !== "removed")
      throw Error("Could not retire the original durable login");
    await observed("closed", stage);
    const result = await pending;
    if (
      !(result instanceof FetchError) ||
      !(result.cause instanceof TypeError) ||
      result.cause.cause !== "cancelled"
    )
      throw Error(
        "Visibility delivered a reply after the original login was revoked",
      );
    try {
      const replacement = await openAccountRestConnection(base, userId);
      await replacement.close();
      throw Error("A removed login could still open a signed connection");
    } catch (error) {
      if (error !== "session_unavailable") throw error;
    }
  } finally {
    await Promise.all([owner.close(), otherWindow.close()]);
  }
}
