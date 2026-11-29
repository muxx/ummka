import type { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

export async function checkTeamChannelChanges(
  prefixedAccount: Awaited<ReturnType<typeof openAccountRestConnection>>,
  teamId: string,
) {
  const created = await prefixedAccount.createTeamChannel(teamId, {
    name: "release-calendar",
    displayName: "Release Calendar",
    type: "P",
    purpose: "Upcoming releases",
    header: "This week",
  });
  if (
    created.kind !== "applied" ||
    created.channelId !== "teamchannelcontract".padEnd(26, "0")
  )
    throw Error("signed team channel creation");
  const roomId = created.channelId;
  const updated = await prefixedAccount.patchTeamChannel(
    { teamId, channelId: roomId },
    { header: "" },
  );
  if (updated.kind !== "applied" || updated.channelId !== roomId)
    throw Error("signed channel property update");
  const archiveRoute = `${prefixedAccount.basePath}/api/v4/channels/${roomId}`;
  for (const query of ["?", "?unexpected=1"]) {
    const result = await prefixedAccount
      .fetchApi(archiveRoute + query, { method: "DELETE" })
      .then(
        () => null,
        (error: unknown) => error,
      );
    if (!(result instanceof TypeError && result.cause === "operation_denied"))
      throw Error("archive with a query reached the native transport");
  }
  const target = { teamId, channelId: roomId };
  const archived = await prefixedAccount.changeTeamChannelArchive(
    target,
    "archive",
  );
  if (archived.kind !== "applied" || archived.channelId !== roomId)
    throw Error("signed channel archive");
  const restored = await prefixedAccount.changeTeamChannelArchive(
    target,
    "restore",
  );
  if (restored.kind !== "applied" || restored.channelId !== roomId)
    throw Error("signed channel restoration");
}
