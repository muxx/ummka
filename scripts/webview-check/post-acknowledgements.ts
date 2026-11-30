import type { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import { FetchError, ResponseError } from "../../vendor/mattermost/index.js";

export const acknowledgementFixture = {
  confirmed: "p".repeat(26),
  expired: "e".repeat(26),
  lost: "l".repeat(26),
  channelId: "c".repeat(26),
  remoteId: "r".repeat(26),
  acknowledgedAt: 1730000000000,
  deadline: "api.acknowledgement.delete.deadline.app_error",
};

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}

export async function checkPostAcknowledgements(
  account: Awaited<ReturnType<typeof openAccountRestConnection>>,
  userId: string,
) {
  const data = acknowledgementFixture;
  const added = await account.addOwnPostAcknowledgement({
    postId: data.confirmed,
    channelId: data.channelId,
  });
  check(
    added.userId === userId &&
      added.postId === data.confirmed &&
      added.channelId === data.channelId &&
      added.remoteId === data.remoteId &&
      added.acknowledgedAt === data.acknowledgedAt,
    "The signed receipt lost its author, post, channel or timestamp",
  );
  await account.removeOwnPostAcknowledgement(data.confirmed);
  const expired = await account
    .removeOwnPostAcknowledgement(data.expired)
    .catch((error: unknown) => error);
  check(
    expired instanceof ResponseError && expired.response.status === 403,
    "The account accepted an expired removal",
  );
  const refusal = await expired.response.json();
  check(
    refusal.id === data.deadline && refusal.status_code === 403,
    "The account lost the exact removal deadline refusal",
  );
  const lost = await account
    .addOwnPostAcknowledgement({ postId: data.lost, channelId: data.channelId })
    .catch((error: unknown) => error);
  check(lost instanceof FetchError, "The signed account accepted a lost reply");
}
