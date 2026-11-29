import {
  type ChannelJoinRequest,
  ChannelJoinRequestFromJSON,
  ChannelsApi,
  type Configuration,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";
import { mutationFailure } from "./mutation-error.ts";

export type OwnPendingRequest = ChannelJoinRequest & { status: "pending" };

function confirmedRequest<S extends "pending" | "withdrawn">(
  data: unknown,
  userId: string,
  channelId: string,
  status: S,
): ChannelJoinRequest & { status: S } {
  const row = ChannelJoinRequestFromJSON(data);
  if (
    !row ||
    row.status !== status ||
    row.userId !== userId ||
    row.channelId !== channelId ||
    !isMattermostId(row.id) ||
    typeof row.message !== "string" ||
    (status === "withdrawn" && row.message !== "") ||
    !isMattermostTime(row.createAt, 1) ||
    !isMattermostTime(row.updateAt, 1) ||
    typeof row.denialReason !== "string" ||
    (row.reviewedBy !== "" && !isMattermostId(row.reviewedBy)) ||
    !isMattermostTime(row.reviewedAt, 0)
  )
    throw new TypeError("Invalid Mattermost channel join request.");
  return { ...row, status };
}

async function responseData(
  response: Response,
  status: number,
): Promise<unknown> {
  if (response.status !== status) {
    void response.body?.cancel().catch(() => {});
    throw new TypeError("Unexpected Mattermost join request HTTP status.");
  }
  return response.json();
}

export function accountChannelJoinRequests(
  config: Configuration,
  userId: string,
  whileOpen: <T>(read: () => Promise<T>, signal?: AbortSignal) => Promise<T>,
) {
  const api = new ChannelsApi(config);
  function target(channelId: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!isMattermostId(channelId) || !isMattermostId(userId))
      throw new TypeError("Invalid Mattermost join request target.");
    return { channelId };
  }
  return {
    readOwnChannelJoinRequest(
      channelId: string,
      signal?: AbortSignal,
    ): Promise<OwnPendingRequest | null> {
      return whileOpen(async () => {
        const scope = target(channelId, signal);
        try {
          const reply = await api.getMyChannelJoinRequestRaw(scope, { signal });
          return confirmedRequest(
            await responseData(reply.raw, 200),
            userId,
            channelId,
            "pending",
          );
        } catch (error) {
          if (
            error instanceof ResponseError &&
            error.response.status === 404 &&
            (await error.response.clone().arrayBuffer()).byteLength === 0
          )
            return null;
          throw error;
        }
      }, signal);
    },
    submitOwnChannelJoinRequest(
      channelId: string,
      message?: string,
      signal?: AbortSignal,
    ) {
      return whileOpen(async () => {
        const scope = target(channelId, signal);
        if (
          message !== undefined &&
          (typeof message !== "string" || Array.from(message).length > 500)
        )
          throw new TypeError(
            "Expected at most 500 code points in a channel join request.",
          );
        try {
          const reply = await api.submitChannelJoinRequestRaw(
            {
              ...scope,
              submitChannelJoinRequestRequest: { message },
            },
            { signal },
          );
          const data = await responseData(reply.raw, 201);
          // The generated approval decoder discards extra fields, including a mismatched owner.
          if (
            data !== null &&
            typeof data === "object" &&
            "status" in data &&
            data.status === "approved" &&
            Object.keys(data).length === 1
          )
            return { kind: "approved" } as const;
          return {
            kind: "pending",
            request: confirmedRequest(data, userId, channelId, "pending"),
          } as const;
        } catch (error) {
          return mutationFailure(error);
        }
      }, signal);
    },
    withdrawOwnChannelJoinRequest(channelId: string, signal?: AbortSignal) {
      return whileOpen(async () => {
        const scope = target(channelId, signal);
        try {
          const reply = await api.withdrawMyChannelJoinRequestRaw(scope, {
            signal,
          });
          return {
            kind: "withdrawn",
            request: confirmedRequest(
              await responseData(reply.raw, 200),
              userId,
              channelId,
              "withdrawn",
            ),
          } as const;
        } catch (error) {
          return mutationFailure(error);
        }
      }, signal);
    },
  };
}
