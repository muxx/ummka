import type { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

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
  stop?.();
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
}
