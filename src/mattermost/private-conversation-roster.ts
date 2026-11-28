import {
  ChannelsApi,
  type Configuration,
} from "../../vendor/mattermost/index.js";
import { isMattermostId } from "./model-fields.ts";
import { loadVisibleProfiles } from "./visible-profiles.ts";

export async function readPrivateConversationRoster(
  config: Configuration,
  userId: string,
  channelId: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (!isMattermostId(userId) || !isMattermostId(channelId))
    throw new TypeError("Invalid Mattermost conversation identity.");
  const channels = new ChannelsApi(config);
  try {
    const channel = await channels.getChannel({ channelId }, { signal });
    signal?.throwIfAborted();
    const kind = channel.type;
    if (
      channel.id !== channelId ||
      (kind !== "D" && kind !== "G") ||
      channel.teamId !== "" ||
      channel.deleteAt !== 0
    )
      throw new TypeError("Expected an active private conversation.");

    // Ask for one more than Mattermost's largest group to detect an oversized roster.
    const members = await channels.getChannelMembers(
      { channelId, page: 0, perPage: 9 },
      { signal },
    );
    signal?.throwIfAborted();
    const ids = new Set<string>();
    for (const member of members) {
      if (
        member.channelId !== channelId ||
        !isMattermostId(member.userId) ||
        ids.has(member.userId)
      )
        throw new TypeError("Invalid Mattermost conversation member.");
      ids.add(member.userId);
    }
    if (ids.size > (kind === "D" ? 2 : 8) || !ids.delete(userId))
      throw new TypeError("Invalid Mattermost conversation roster.");

    const profiles = await loadVisibleProfiles(
      config,
      { ids: [...ids], usernames: [] },
      signal,
    );
    signal?.throwIfAborted();
    if (profiles.length !== ids.size)
      throw new TypeError("Incomplete Mattermost conversation profiles.");
    return { kind, profiles };
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  }
}
