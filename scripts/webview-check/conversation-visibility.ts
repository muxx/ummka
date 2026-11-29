import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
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
        account.readWorkspaceSettings(),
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
      "Visibility changed local settings or leaked across connections",
    );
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
