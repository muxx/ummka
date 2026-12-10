import { ResponseError } from "../../vendor/mattermost/index.js";
import { isMattermostId } from "../mattermost/model-fields.ts";
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import { nextPostDestinationStep } from "./post-destination-step.ts";

type Account = Pick<
  Awaited<ReturnType<typeof openAccountRestConnection>>,
  "readFileAnchor" | "readPostAnchor" | "readPostDestination"
>;
type Source =
  | { kind: "file"; id: string }
  | {
      kind: "post";
      id: string;
      namedChannel?:
        | { kind: "G"; channelId: string }
        | {
            kind: "D";
            channelId?: string;
            verify: (id: string) => Promise<boolean>;
          }
        | {
            teamId: string;
            channelId: string;
            kind: "O" | "P";
            joined: boolean;
          };
    };

export async function inspectPostTarget(
  account: Account,
  source: Source,
  selectedTeamId: string | null,
  signal?: AbortSignal,
) {
  let retentionHeader: string | undefined;
  try {
    signal?.throwIfAborted();
    if (
      (source.kind !== "post" && source.kind !== "file") ||
      !isMattermostId(source.id) ||
      (selectedTeamId !== null && !isMattermostId(selectedTeamId))
    )
      throw new TypeError("Invalid Mattermost navigation target.");
    let postId = source.id;
    let fileChannelId: string | undefined;
    if (source.kind === "file") {
      retentionHeader = "first-inaccessible-file-time";
      const file = await account.readFileAnchor(source.id, signal);
      signal?.throwIfAborted();
      if (file.postId === null) return { kind: "unattachedFile" } as const;
      postId = file.postId;
      fileChannelId = file.channelId;
    }
    retentionHeader = undefined;
    const destination = await account.readPostDestination(postId, signal);
    signal?.throwIfAborted();
    if (fileChannelId !== undefined && fileChannelId !== destination.channel.id)
      throw new TypeError(
        "File and post belong to different Mattermost channels.",
      );
    const namedChannel = source.kind === "post" ? source.namedChannel : null;
    if (
      namedChannel &&
      ((namedChannel.channelId !== undefined &&
        destination.channel.id !== namedChannel.channelId) ||
        destination.channel.kind !== namedChannel.kind ||
        ("teamId" in namedChannel
          ? destination.team?.id !== namedChannel.teamId ||
            !destination.team.joined ||
            destination.channel.joined !== namedChannel.joined
          : destination.team !== null || !destination.channel.joined))
    )
      return { kind: "unavailable" } as const;
    if (
      namedChannel?.kind === "D" &&
      !(await namedChannel.verify(destination.channel.id))
    )
      return { kind: "unavailable" } as const;
    signal?.throwIfAborted();
    const step = nextPostDestinationStep(destination, selectedTeamId);
    if (step.kind === "joinTeam")
      return { ...step, channel: destination.channel };
    if (step.kind !== "readPost") return step;
    retentionHeader = "first-inaccessible-post-time";
    const anchor = await account.readPostAnchor(postId, signal, step.channelId);
    signal?.throwIfAborted();
    if (anchor.channelId !== step.channelId)
      throw new TypeError(
        "Post and destination belong to different Mattermost channels.",
      );
    if (!anchor.post)
      return { kind: anchor.deleted ? "deleted" : "unavailable" } as const;
    return {
      kind: "ready",
      teamId: step.teamId,
      postId: anchor.postId,
      channelId: anchor.channelId,
      rootId: anchor.rootId,
      post: anchor.post,
    } as const;
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof ResponseError) {
      if (error.response.status === 404)
        return { kind: "unavailable" } as const;
      if (
        error.response.status === 403 &&
        retentionHeader &&
        error.response.headers.get(retentionHeader) === "1"
      )
        return { kind: "archived" } as const;
    }
    throw error;
  }
}
