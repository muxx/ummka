import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import type { SidebarDisplaySetting } from "../../src/mattermost/sidebar-display-settings.ts";
import { FetchError, ResponseError } from "../../vendor/mattermost/index.js";

export async function checkSidebarDisplaySettings(
  account: Awaited<ReturnType<typeof openAccountRestConnection>>,
  userId: string,
  observed: (step: string, name: string) => Promise<void>,
) {
  function limit(value: 10 | 15 | 20 | 40, signal?: AbortSignal) {
    return account.updateSidebarDisplaySetting(
      { kind: "conversationLimit", value },
      signal,
    );
  }
  const previous = (await account.readWorkspaceSettings()).preferences;
  if (previous?.limit !== 18)
    throw Error("Expected an older saved limit before the sidebar writes");
  const invalid = await account
    .updateSidebarDisplaySetting({
      kind: "conversationLimit",
      value: 18,
    } as unknown as SidebarDisplaySetting)
    .catch((error: unknown) => error);
  if (!(invalid instanceof TypeError))
    throw Error("An invalid sidebar limit reached HTTP");
  const denied = await limit(10).catch((error: unknown) => error);
  if (!(denied instanceof ResponseError) || denied.response.status !== 403)
    throw Error("A server refusal confirmed the sidebar limit");
  await denied.response.text();
  const incomplete = await limit(15).catch((error: unknown) => error);
  if (!(incomplete instanceof TypeError))
    throw Error("A missing receipt confirmed the sidebar limit");
  const lost = await limit(20).catch((error: unknown) => error);
  if (!(lost instanceof FetchError))
    throw Error("A lost response confirmed the sidebar limit");
  if ((await account.readWorkspaceSettings()).preferences?.limit !== 18)
    throw Error("The lost response changed the local sidebar settings");
  if (!(await account.refreshJoinedTeams()))
    throw Error("Could not re-read the signed sidebar settings");
  const readBack = (await account.readWorkspaceSettings()).preferences;
  if (
    readBack?.limit !== 20 ||
    readBack.separateUnreads !== previous.separateUnreads
  )
    throw Error("The server read did not confirm the exact sidebar change");

  if (
    (await account.updateSidebarDisplaySetting({
      kind: "separateUnreads",
      value: false,
    })) !== "confirmed"
  )
    throw Error("An HTTP 200 and OK failed to confirm unread grouping");
  if (!(await account.refreshJoinedTeams()))
    throw Error("Could not refresh unread grouping");
  const ungrouped = (await account.readWorkspaceSettings()).preferences;
  if (ungrouped?.limit !== 20 || ungrouped.separateUnreads !== false)
    throw Error("Changing grouping did not preserve the selected limit");

  const retiring = await openAccountRestConnection(account.basePath, userId);
  const pending = retiring
    .updateSidebarDisplaySetting({ kind: "conversationLimit", value: 40 })
    .catch((error: unknown) => error);
  try {
    await Promise.race([
      observed("received", "sidebar-display-setting-retire"),
      pending.then(() => {
        throw Error("The sidebar write completed before account closure");
      }),
    ]);
  } finally {
    await retiring.close();
  }
  await observed("closed", "sidebar-display-setting-retire");
  if ((await pending) !== "cancelled")
    throw Error("A closed account confirmed the sidebar change");
}
