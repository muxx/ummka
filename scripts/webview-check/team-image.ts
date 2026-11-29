import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import { ResponseError } from "../../vendor/mattermost/index.js";

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;

export async function checkTeamImage(
  account: Account,
  userId: string,
  observed: (step: string, name: string) => Promise<void>,
) {
  const id = "Team0123456789012345678901";
  const current = { id, lastTeamIconUpdate: 23 };
  if ((await account.readTeamImage({ id })) !== null)
    throw Error("Missing version generated an image");
  const icon = await account.readTeamImage(current);
  if (icon?.type !== "image/png") throw Error("Signed PNG missing");
  const header = new DataView(await icon.slice(0, 24).arrayBuffer());
  if (header.getUint32(0) !== 0x89504e47 || header.getUint32(16) !== 48)
    throw Error("Signed PNG differs from fixture");

  const peer = await openAccountRestConnection(
    `${account.basePath}/command-suggestions-peer`,
    "b".repeat(26),
  );
  try {
    const denied = await failed(peer.readTeamImage(current));
    if (!(denied instanceof ResponseError) || denied.response.status !== 403)
      throw Error("Peer acquired an image without team access");
  } finally {
    await peer.close();
  }

  for (const [lastTeamIconUpdate, name] of [
    [24, "stale-team-image"],
    [25, "removed-team-image"],
  ] as const) {
    const error = await failed(
      account.readTeamImage({ id, lastTeamIconUpdate }),
    );
    if (
      !(error instanceof TypeError) ||
      !error.message.includes("version changed")
    )
      throw Error(`Unexpected version check result: ${String(error)}`);
    await observed("closed", name);
  }

  const retiring = await openAccountRestConnection(account.basePath, userId);
  const pending = failed(
    retiring.readTeamImage({ id, lastTeamIconUpdate: 26 }),
  );
  try {
    await Promise.race([
      observed("received", "retired-team-image"),
      pending.then(() => {
        throw Error("Team image ended before retirement");
      }),
    ]);
  } finally {
    await retiring.close();
  }
  if ((await pending) !== "cancelled")
    throw Error("Retired team image returned bytes");
  await observed("closed", "retired-team-image");
  if ((await failed(retiring.readTeamImage(current))) !== "unknown_connection")
    throw Error("Closed account started a team image request");
}

async function failed(request: Promise<unknown>) {
  try {
    await request;
  } catch (error) {
    return error;
  }
  throw Error("Unexpectedly read a team image");
}
