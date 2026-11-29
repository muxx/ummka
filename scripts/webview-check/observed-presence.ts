import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

export async function checkObservedPresence(
  connection: Awaited<ReturnType<typeof openAccountRestConnection>>,
  userId: string,
  observed: (step: string, name: string) => Promise<void>,
) {
  const { presence } = connection;
  const peer = "b".repeat(26);
  let stop: (() => void) | undefined;
  await new Promise<void>((resolve, reject) => {
    stop = presence.watch([userId, peer, userId], (issue) => {
      if (issue) reject(Error(issue));
      else resolve();
    });
    presence.setActive(true);
  });
  if (
    presence.get(peer)?.dndEndTime !== 1700003600 ||
    presence.get(userId)?.status !== "offline"
  )
    throw Error("account-presence-result");
  let confirmed: number | undefined;
  const unsubscribe = presence.watch([userId], () => {
    confirmed = presence.get(userId)?.dndEndTime;
  });
  try {
    const accepted = await presence.setOwn({
      status: "dnd",
      dndEndTime: 1700003729,
    });
    if (
      accepted.userId !== userId ||
      accepted.status !== "dnd" ||
      !accepted.manual ||
      accepted.dndEndTime !== 1700003700 ||
      confirmed !== 1700003700 ||
      presence.get(peer)?.dndEndTime !== 1700003600
    )
      throw Error("account-confirmed-own-presence");
  } finally {
    unsubscribe();
    stop?.();
  }
  const pendingId = "h".repeat(26);
  let notified = false;
  const cancel = presence.watch([pendingId], () => {
    notified = true;
  });
  await observed("received", "presence-headers");
  presence.setActive(false);
  await observed("closed", "presence-headers");
  cancel();
  if (
    notified ||
    presence.get(pendingId) ||
    presence.get(peer)?.status !== "dnd"
  )
    throw Error("account-presence-pause");

  const retiring = await openAccountRestConnection(connection.basePath, userId);
  try {
    const pending = retiring.presence
      .setOwn({ status: "away" })
      .catch((error: unknown) => error);
    await observed("received", "presence-write-headers");
    await retiring.close();
    await observed("closed", "presence-write-headers");
    const rejected = await pending;
    if (
      !(rejected instanceof DOMException) ||
      rejected.name !== "AbortError" ||
      retiring.presence.get(userId) ||
      presence.get(userId)?.dndEndTime !== 1700003700
    )
      throw Error("retired-account-own-presence");
  } finally {
    await retiring.close().catch((error) => {
      if (error !== "unknown_connection") throw error;
    });
  }
  const unconfirmed = await presence.setOwn({ status: "offline" }).then(
    () => false,
    () => true,
  );
  if (!unconfirmed || presence.get(userId)?.status !== "dnd")
    throw Error("The lost write reply was treated as confirmation");
  const checked = await presence.refreshOwn();
  if (
    checked.userId !== userId ||
    checked.status !== "offline" ||
    !checked.manual ||
    presence.get(userId) !== checked ||
    presence.get(peer)?.status !== "dnd"
  )
    throw Error(
      "Fresh signed readback did not publish the confirmed owner row",
    );
}
