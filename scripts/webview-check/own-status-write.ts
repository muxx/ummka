import {
  type Configuration,
  StatusApi,
} from "../../vendor/mattermost/index.js";

export async function checkOwnStatusWrite(
  config: Configuration,
  userId: string,
) {
  const status = await new StatusApi(config).updateUserStatus({
    userId,
    updateUserStatusRequest: { userId, status: "dnd", dndEndTime: 1700003609 },
  });
  if (
    status.userId !== userId ||
    status.status !== "dnd" ||
    status.manual !== true ||
    status.lastActivityAt !== 1700000000123 ||
    status.dndEndTime !== 1700003580
  )
    throw Error(
      "The generated status PUT did not decode the saved server status",
    );
}
