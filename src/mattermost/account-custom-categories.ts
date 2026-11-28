import {
  ChannelsApi,
  type Configuration,
} from "../../vendor/mattermost/index.js";
import { isMattermostId } from "./model-fields.ts";

export function accountCustomCategories(
  config: Configuration,
  userId: string,
  whileOpen: <T>(
    operation: () => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>,
) {
  const channels = new ChannelsApi(config);
  return {
    createCustomCategory(
      teamId: string,
      displayName: string,
      channelIds: readonly string[],
      signal?: AbortSignal,
    ) {
      return whileOpen(async () => {
        signal?.throwIfAborted();
        if (
          !isMattermostId(teamId) ||
          !isMattermostId(userId) ||
          typeof displayName !== "string" ||
          !displayName.length ||
          !Array.isArray(channelIds) ||
          !channelIds.every(isMattermostId)
        )
          throw new TypeError("Invalid Mattermost custom category.");
        const requested = new Set(channelIds);
        const response = await channels.createSidebarCategoryForTeamForUserRaw(
          {
            teamId,
            userId: "me",
            sidebarCategoryWithChannels: {
              teamId,
              userId,
              displayName,
              channelIds: [...requested],
            },
          },
          { signal },
        );
        const category = await response.value();
        if (
          response.raw.status !== 200 ||
          !isMattermostId(category?.id) ||
          category.type !== "custom" ||
          category.userId !== userId ||
          category.teamId !== teamId ||
          category.displayName !== displayName ||
          !Array.isArray(category.channelIds) ||
          !category.channelIds.every((id) => requested.has(id)) ||
          new Set(category.channelIds).size !== category.channelIds.length
        )
          throw new TypeError(
            "Mattermost did not confirm the custom category.",
          );
        return { id: category.id, channelIds: category.channelIds };
      }, signal);
    },
    removeCustomCategory(
      teamId: string,
      categoryId: string,
      signal?: AbortSignal,
    ) {
      return whileOpen(async () => {
        signal?.throwIfAborted();
        if (
          !isMattermostId(teamId) ||
          !isMattermostId(userId) ||
          !isMattermostId(categoryId)
        )
          throw new TypeError("Invalid Mattermost custom category.");
        const response = await channels.removeSidebarCategoryForTeamForUserRaw(
          { teamId, userId: "me", categoryId },
          { signal },
        );
        if (
          response.raw.status !== 200 ||
          (await response.value())?.status !== "OK"
        )
          throw new TypeError("Mattermost did not confirm category deletion.");
      }, signal);
    },
  };
}
