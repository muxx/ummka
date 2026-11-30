import {
  type ApiResponse,
  type Configuration,
  type CreateScheduledPostRequest,
  type ScheduledPost,
  ScheduledPostApi,
  type UpdateScheduledPostRequest,
} from "../../vendor/mattermost/index.js";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";
import { mutationFailure } from "./mutation-error.ts";

function validRoot(value: unknown): boolean {
  return value === "" || isMattermostId(value);
}

function validateContent(post: CreateScheduledPostRequest) {
  if (
    !isMattermostId(post.channelId) ||
    !validRoot(post.rootId ?? "") ||
    !isMattermostTime(post.scheduledAt, 1) ||
    typeof post.message !== "string" ||
    (post.fileIds !== undefined &&
      (!Array.isArray(post.fileIds) || !post.fileIds.every(isMattermostId)))
  )
    throw new TypeError("Invalid Mattermost scheduled post content.");
}

async function expectStatus<T>(response: ApiResponse<T>, status: number) {
  if (response.raw.status !== status) {
    void response.raw.body?.cancel().catch(() => {});
    throw new TypeError(
      "Unexpected Mattermost scheduled post response status.",
    );
  }
  return response.value();
}

export function accountScheduledPosts(
  config: Configuration,
  userId: string,
  whileOpen: <T>(
    read: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>,
  socketId: () => Promise<string | null>,
) {
  const api = new ScheduledPostApi(config);

  function confirmed(
    row: ScheduledPost,
    target?: { channelId: string; rootId?: string },
    id?: string,
  ) {
    if (
      row?.userId !== userId ||
      !isMattermostId(row.id) ||
      !isMattermostId(row.channelId) ||
      !validRoot(row.rootId) ||
      typeof row.message !== "string" ||
      !isMattermostTime(row.createAt, 1) ||
      !isMattermostTime(row.scheduledAt, 1) ||
      (target &&
        (row.channelId !== target.channelId ||
          row.rootId !== (target.rootId ?? ""))) ||
      (id && row.id !== id)
    )
      throw new TypeError("Invalid Mattermost scheduled post receipt.");
    return row;
  }

  async function mutate(
    active: AbortSignal,
    send: (
      connectionId: string | undefined,
    ) => Promise<ApiResponse<ScheduledPost>>,
    target?: { channelId: string; rootId?: string },
    id?: string,
  ) {
    active.throwIfAborted();
    const connectionId = await socketId();
    active.throwIfAborted();
    if (connectionId !== null && !isMattermostId(connectionId))
      throw new TypeError("Invalid Mattermost connection ID.");
    try {
      const post = await expectStatus(
        await send(connectionId ?? undefined),
        201,
      );
      return { kind: "confirmed", post: confirmed(post, target, id) } as const;
    } catch (error) {
      return await mutationFailure(error);
    } finally {
      // The generated transport can wrap an abort before response headers.
      active.throwIfAborted();
    }
  }

  return {
    readScheduledPosts(
      teamId: string,
      includeDirectChannels: boolean,
      signal?: AbortSignal,
    ) {
      return whileOpen(async (active) => {
        active.throwIfAborted();
        if (
          !isMattermostId(teamId) ||
          typeof includeDirectChannels !== "boolean"
        )
          throw new TypeError("Invalid Mattermost scheduled post scope.");
        try {
          const groups = await expectStatus(
            await api.getUserScheduledPostsRaw(
              { teamId, includeDirectChannels },
              { signal: active },
            ),
            200,
          );
          const team = Object.hasOwn(groups, teamId) && groups[teamId];
          const direct =
            Object.hasOwn(groups, "directChannels") && groups.directChannels;
          if (
            !Array.isArray(team) ||
            (includeDirectChannels && !Array.isArray(direct))
          )
            throw new TypeError("Invalid Mattermost scheduled post groups.");
          for (const row of team) confirmed(row);
          if (includeDirectChannels && Array.isArray(direct)) {
            for (const row of direct) confirmed(row);
            return { team, directChannels: direct };
          }
          return { team };
        } finally {
          active.throwIfAborted();
        }
      }, signal);
    },

    createScheduledPost(
      post: CreateScheduledPostRequest,
      signal?: AbortSignal,
    ) {
      return whileOpen((active) => {
        validateContent(post);
        return mutate(
          active,
          (connectionId) =>
            api.createScheduledPostRaw(
              { createScheduledPostRequest: post, connectionId },
              { signal: active },
            ),
          post,
        );
      }, signal);
    },

    updateScheduledPost(
      post: UpdateScheduledPostRequest,
      signal?: AbortSignal,
    ) {
      return whileOpen((active) => {
        validateContent(post);
        if (
          post.userId !== userId ||
          !isMattermostId(post.id) ||
          !isMattermostTime(post.createAt, 1)
        )
          throw new TypeError("Invalid Mattermost scheduled post identity.");
        return mutate(
          active,
          (connectionId) =>
            api.updateScheduledPostRaw(
              {
                scheduledPostId: post.id,
                updateScheduledPostRequest: post,
                connectionId,
              },
              { signal: active },
            ),
          post,
          post.id,
        );
      }, signal);
    },

    deleteScheduledPost(scheduledPostId: string, signal?: AbortSignal) {
      return whileOpen((active) => {
        if (!isMattermostId(scheduledPostId))
          throw new TypeError("Invalid Mattermost scheduled post ID.");
        return mutate(
          active,
          (connectionId) =>
            api.deleteScheduledPostRaw(
              { scheduledPostId, connectionId },
              { signal: active },
            ),
          undefined,
          scheduledPostId,
        );
      }, signal);
    },
  };
}
