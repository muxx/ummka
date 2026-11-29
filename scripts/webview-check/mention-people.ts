import { teammateName } from "../../src/mattermost/channel-profiles.ts";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import { ResponseError } from "../../vendor/mattermost/index.js";

const user = "Abc01234567890123456789012";
const peer = "b".repeat(26);
const team = "t".repeat(26);
const channel = "c".repeat(26);

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

export async function checkMentionPeople(
  origin: string,
  observe: (phase: string, name: string) => Promise<unknown>,
) {
  const owner = await openAccountRestConnection(`${origin}/team/chat`, user);
  const other = await openAccountRestConnection(
    `${origin}/team/chat/secondary`,
    peer,
  );
  let open = true;
  try {
    const found = await owner.readMentionPeople(team, channel, "И +&");
    check(
      found.users.map(({ username }) => username).join() ===
        "zeta,alice:remote" &&
        found.outOfChannel.map(({ username }) => username).join() === "other" &&
        Object.keys(found.users[0]).sort().join() ===
          "firstName,id,lastName,nickname,remoteUsername,username" &&
        teammateName(found.users[0], "full_name") === "Zeta Name" &&
        teammateName(found.users[1], "username") === "alice",
      "The signed mention read changed the two sections, name format or projection",
    );
    const empty = await owner.readMentionPeople(team, channel, "");
    check(
      !empty.users.length && !empty.outOfChannel.length,
      "Missing optional mention section did not yield an empty list",
    );
    const denied = await other
      .readMentionPeople(team, channel, "И +&")
      .catch((error) => error);
    check(
      denied instanceof ResponseError && denied.response.status === 403,
      "The denied account did not preserve its own HTTP response",
    );
    await denied.response.body?.cancel();
    for (const prefix of ["malformed", "unsafe"]) {
      const failure = await owner
        .readMentionPeople(team, channel, prefix)
        .catch((error) => error);
      check(
        failure instanceof TypeError,
        `The signed ${prefix} response yielded mention candidates`,
      );
    }
    const stop = new AbortController();
    const cancelled = owner
      .readMentionPeople(team, channel, "mention-cancel-body", stop.signal)
      .catch((error) => error);
    await Promise.race([
      observe("received", "mention-cancel-body"),
      cancelled.then(() => {
        throw Error("Mention request did not reach the server");
      }),
    ]);
    stop.abort("new mention prefix");
    check(
      (await cancelled) === "new mention prefix",
      "Cancel did not preserve the caller's reason",
    );
    await observe("closed", "mention-cancel-body");

    const late = owner
      .readMentionPeople(team, channel, "mention-close")
      .catch((error) => error);
    await Promise.race([
      observe("received", "mention-close"),
      late.then(() => {
        throw Error("Late mention request did not reach the server");
      }),
    ]);
    await owner.close();
    open = false;
    check((await late) === "cancelled", "A retired account yielded mentions");
    await observe("closed", "mention-close");
  } finally {
    if (open) await owner.close();
    await other.close();
  }
}
