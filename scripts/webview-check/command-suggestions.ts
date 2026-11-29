import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import { ResponseError } from "../../vendor/mattermost/index.js";

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;

export async function checkCommandSuggestions(
  owner: Account,
  teamId: string,
  observed: (step: string, name: string) => Promise<void>,
) {
  const channelId = "c".repeat(26);
  const rootId = "r".repeat(26);
  const userInput = "/Release  N+✓  ";
  const readDrafts = () =>
    Promise.all([
      owner.readDraft({ channelId }),
      owner.readDraft({ channelId, rootId }),
    ]);
  const before = await readDrafts();
  if (
    before.some(({ message, revision }) => !message || !revision) ||
    before[0].message === before[1].message
  )
    throw Error("Expected distinct saved drafts in the channel and thread");
  const catalog = await owner.readCommandCatalog(teamId);
  if (
    catalog.length !== 2 ||
    catalog[0].trigger !== "help" ||
    catalog[0].id !== "" ||
    catalog[1].trigger !== "release" ||
    catalog[1].iconUrl !== "https://example.test/command.png" ||
    catalog[1].autocompleteIconData !== "catalog-icon"
  )
    throw Error("The signed catalog did not preserve command metadata");

  const query = { teamId, channelId, userInput };
  const regular = await owner.readCommandSuggestions(query);
  if (regular.length !== 1 || regular[0].complete !== "Release  N+✓  notes ")
    throw Error("The signed channel input did not preserve its completion");
  const thread = await owner.readCommandSuggestions({ ...query, rootId });
  if (
    thread.length !== 2 ||
    thread[0].suggestion !== "notes" ||
    thread[0].description !== "Notes in the current thread" ||
    thread[0].iconData !== "suggestion-icon" ||
    thread[1].complete !== "Release  N+✓  " ||
    thread[1].suggestion !== "" ||
    thread[1].hint !== "[text]"
  )
    throw Error("The signed thread read did not preserve its suggestions");
  if (
    (await owner.readCommandSuggestions({ ...query, userInput: "/missing" }))
      .length
  )
    throw Error("An empty command suggestion list was not preserved");
  const refusal = await owner
    .readCommandCatalog("n".repeat(26))
    .catch((error: unknown) => error);
  if (
    !(refusal instanceof ResponseError) ||
    refusal.response.status !== 403 ||
    (await refusal.response.json()).id !== "api.context.permissions.app_error"
  )
    throw Error("The command catalog lost the authenticated HTTP refusal");

  const stage = "command-suggestions-held";
  const controller = new AbortController();
  const pending = owner
    .readCommandSuggestions(
      { ...query, userInput: "/held", rootId },
      controller.signal,
    )
    .catch((error: unknown) => error);
  await Promise.race([
    observed("received", stage),
    pending.then(() => {
      throw Error("Command autocomplete settled before the cancellation");
    }),
  ]);
  controller.abort("cancelled");
  await observed("closed", stage);
  if ((await pending) !== "cancelled")
    throw Error("Cancelled command autocomplete returned a result");

  // The account responses fixture has already signed out of /secondary.
  const second = await openAccountRestConnection(
    `${owner.basePath}/command-suggestions-peer`,
    "b".repeat(26),
  );
  try {
    const rows = await second.readCommandCatalog(teamId);
    if (rows.length !== 1 || rows[0].trigger !== "secondary")
      throw Error("The other account did not get its own command catalog");
  } finally {
    await second.close();
  }
  if ((await owner.readStoredCommandCatalog(teamId)) !== null)
    throw Error(
      "A signed read unexpectedly changed the stored command catalog",
    );
  if (!(await owner.refreshCommandCatalog(teamId)))
    throw Error("Could not publish the catalog for the joined team");
  const stored = await owner.readStoredCommandCatalog(teamId);
  if (
    !stored ||
    stored.length !== catalog.length ||
    catalog.some((row, index) => {
      const fields = [
        ...new Set([...Object.keys(row), ...Object.keys(stored[index])]),
      ].sort();
      return (
        JSON.stringify(row, fields) !== JSON.stringify(stored[index], fields)
      );
    })
  )
    throw Error("The signed local catalog lost fields or order");
  if (JSON.stringify(await readDrafts()) !== JSON.stringify(before))
    throw Error("Signed command reads changed the channel or thread draft");
}
