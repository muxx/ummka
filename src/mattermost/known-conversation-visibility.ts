import {
  type Configuration,
  type Preference,
  PreferencesApi,
} from "../../vendor/mattermost/index.js";
import { directPartnerId } from "./channel-profiles.ts";
import { assertAccountPreference } from "./model-fields.ts";
import type { TeamSidebar } from "./team-sidebar.ts";
import type { SidebarPreferences } from "./workspace-preferences.ts";

function conversationPreference(
  userId: string,
  channelId: string,
  sidebar: TeamSidebar["data"] | undefined,
) {
  const channel = sidebar?.channels.find((entry) => entry.id === channelId);
  if (channel?.kind !== "D" && channel?.kind !== "G")
    throw new TypeError("Expected a known direct or group conversation.");

  const direct = channel.kind === "D";
  const name = direct ? directPartnerId(channel.name, userId) : channelId;
  if (!name) throw new TypeError("Invalid direct conversation participants.");
  return {
    userId,
    category: direct ? "direct_channel_show" : "group_channel_show",
    name,
  };
}

async function writeVisibility(
  config: Configuration,
  preference: Preference[],
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  try {
    const response = await new PreferencesApi(config).updatePreferencesRaw(
      { userId: "me", preference },
      { signal },
    );
    if (response.raw.status !== 200) {
      void response.raw.body?.cancel().catch(() => {});
    } else if ((await response.value())?.status === "OK") {
      return "confirmed" as const;
    }
    throw new TypeError(
      "Mattermost did not confirm the conversation visibility change.",
    );
  } finally {
    // The generated runtime wraps cancellation received before response headers.
    signal?.throwIfAborted();
  }
}

export async function reopenKnownConversation(
  config: Configuration,
  userId: string,
  channelId: string,
  sidebar: TeamSidebar["data"] | undefined,
  preferences: SidebarPreferences | null,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const key = conversationPreference(userId, channelId, sidebar);
  const { category, name } = key;
  if (
    category === "direct_channel_show"
      ? preferences?.directShown[name]
      : preferences?.groupShown[name]
  )
    return "alreadyShown" as const;

  return writeVisibility(
    config,
    [
      { ...key, value: "true" },
      {
        userId,
        category: "channel_open_time",
        name: channelId,
        value: Date.now().toString(),
      },
    ],
    signal,
  );
}

export async function closeKnownConversation(
  config: Configuration,
  userId: string,
  channelId: string,
  sidebar: TeamSidebar["data"] | undefined,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const key = conversationPreference(userId, channelId, sidebar);
  return writeVisibility(config, [{ ...key, value: "false" }], signal);
}

export async function readKnownConversationVisibility(
  config: Configuration,
  userId: string,
  channelId: string,
  sidebar: TeamSidebar["data"] | undefined,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const { category, name } = conversationPreference(userId, channelId, sidebar);
  try {
    // A 400 can also mean a failed database read. Keep the actual transport error.
    const response = await new PreferencesApi(
      config,
    ).getPreferencesByCategoryByNameRaw(
      { userId: "me", category, preferenceName: name },
      { signal },
    );
    if (response.raw.status !== 200) {
      void response.raw.body?.cancel().catch(() => {});
      throw new TypeError(
        "Mattermost did not return a conversation visibility preference.",
      );
    }
    const row = await response.value();
    assertAccountPreference(row, userId);
    if (
      row.category !== category ||
      row.name !== name ||
      (row.value !== "false" && row.value !== "true")
    )
      throw new TypeError(
        "Invalid Mattermost conversation visibility preference.",
      );
    return row.value === "false" ? "closed" : "open";
  } finally {
    signal?.throwIfAborted();
  }
}
