import type { ThreadReadReply } from "../mattermost/thread-read-coordination.ts";

type ReceiptInput = {
  linkedId?: string;
  verifiedEnd?: ThreadReadReply;
  arrival?: ThreadReadReply;
  readThrough?: number;
  lastViewedAt?: number;
  pendingEnd?: { kind: "mention" | "reply"; at: number };
};

// Choose the window boundary and retry key together. Visibility, verified
// coverage and permission to send the receipt are checked by the caller.
export function threadReceiptTarget({
  linkedId,
  verifiedEnd,
  arrival,
  readThrough,
  lastViewedAt,
  pendingEnd,
}: ReceiptInput) {
  const liveReply =
    arrival && readThrough !== undefined && arrival.createAt > readThrough
      ? arrival
      : undefined;

  // A live event can name another reply in the same millisecond. Only a
  // verified end can advance a linked visit past its initial target.
  const bounded = linkedId !== undefined;
  const limit = bounded ? (verifiedEnd?.id ?? linkedId) : undefined;
  let replyToRead: ThreadReadReply | undefined;
  if (!bounded && liveReply) replyToRead = liveReply;
  else if (
    verifiedEnd &&
    (pendingEnd ||
      (lastViewedAt !== undefined && verifiedEnd.createAt > lastViewedAt) ||
      liveReply)
  )
    replyToRead = verifiedEnd;

  // Another device can read the reply but leave its mention. Retry that
  // mention even though the last reply ID stayed the same.
  let readTarget = replyToRead?.id ?? "entry";
  if (
    replyToRead &&
    pendingEnd?.kind === "mention" &&
    replyToRead.createAt === pendingEnd.at
  )
    readTarget = `mention:${replyToRead.id}`;
  return { limit, liveReply, replyToRead, readTarget };
}
