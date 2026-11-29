import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import { FetchError, ResponseError } from "../../vendor/mattermost/index.js";

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;

export async function checkCloseKnownConversation(
  account: Account,
  userId: string,
  teamId: string,
  channelId: string,
  observed: (step: string, name: string) => Promise<void>,
) {
  const location = { channelId };
  const previous = await account.readDraft(location);
  const saved = await account.saveDraft({
    ...location,
    expectedRevision: previous.revision,
    message: "Retain the draft while hiding this group",
  });
  if (saved.kind !== "saved") throw Error("Could not prepare the draft");
  const sidebar = await account.readTeamSidebar(teamId);
  const shown = (await account.readWorkspaceSettings()).preferences;
  const openTime = shown?.viewTimes[channelId];
  if (!sidebar?.selectedChannel || !shown?.groupShown[channelId] || !openTime)
    throw Error("The fixture needs a shown group and a selected channel");

  const invalid = await account
    .closeKnownConversation(teamId, sidebar.selectedChannel)
    .catch((error: unknown) => error);
  if (!(invalid instanceof TypeError))
    throw Error("Closing an ordinary channel reached the server");

  const denied = await account
    .closeKnownConversation(teamId, channelId)
    .catch((error: unknown) => error);
  if (!(denied instanceof ResponseError) || denied.response.status !== 403)
    throw Error("A server denial confirmed the close");
  await denied.response.text();
  const incomplete = await account
    .closeKnownConversation(teamId, channelId)
    .catch((error: unknown) => error);
  if (!(incomplete instanceof TypeError))
    throw Error("An incomplete receipt confirmed the close");

  const lost = await account
    .closeKnownConversation(teamId, channelId)
    .catch((error: unknown) => error);
  if (!(lost instanceof FetchError))
    throw Error("A response lost before headers confirmed the close");
  if (
    !(await account.readWorkspaceSettings()).preferences?.groupShown[channelId]
  )
    throw Error("The write changed the locally stored visibility");
  if (!(await account.refreshJoinedTeams()))
    throw Error("Could not check the lost response with an ordinary read");
  const hidden = (await account.readWorkspaceSettings()).preferences;
  if (
    !hidden ||
    hidden.groupShown[channelId] ||
    hidden.viewTimes[channelId] !== openTime
  )
    throw Error("The read did not confirm only the visibility change");

  if ((await account.closeKnownConversation(teamId, channelId)) !== "confirmed")
    throw Error("A stale hidden snapshot suppressed the explicit PUT");

  const retiring = await openAccountRestConnection(account.basePath, userId);
  const pending = retiring
    .closeKnownConversation(teamId, channelId)
    .catch((error: unknown) => error);
  try {
    await Promise.race([
      observed("received", "known-conversation-close-retire"),
      pending.then(() => {
        throw Error("The pending close completed before account retirement");
      }),
    ]);
  } finally {
    await retiring.close();
  }
  await observed("closed", "known-conversation-close-retire");
  if ((await pending) !== "cancelled")
    throw Error("The retired account's close delivered a receipt");

  const neighbor = await openAccountRestConnection(
    new URL("/system-post-check", account.basePath).href,
    "f".repeat(26),
  );
  try {
    if ((await neighbor.readDraft(location)).revision !== null)
      throw Error("A different signed account inherited the owner's draft");
    const foreign = await neighbor
      .closeKnownConversation(teamId, channelId)
      .catch((error: unknown) => error);
    if (
      !(foreign instanceof TypeError) ||
      foreign.message !== "Expected a known direct or group conversation."
    )
      throw Error("A different signed account inherited the known group");
  } finally {
    await neighbor.close();
  }
  const kept = await account.readDraft(location);
  if (
    JSON.stringify(await account.readTeamSidebar(teamId)) !==
      JSON.stringify(sidebar) ||
    kept.message !== saved.draft.message ||
    kept.revision !== saved.draft.revision
  )
    throw Error("Closing the group changed its draft or the selected sidebar");
}
