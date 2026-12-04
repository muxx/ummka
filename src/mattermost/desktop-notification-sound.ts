import type { UserNotifyProps } from "../../vendor/mattermost/index.js";

type Settings = Pick<
  UserNotifyProps,
  "desktopSound" | "desktopNotificationSound"
>;

function savedMelody(value: string | undefined) {
  return value && value !== "default" ? value : undefined;
}

/** Whether to play and which melody to play inherit independently. */
export function desktopNotificationSound(account: Settings, channel: Settings) {
  const accountEnabled =
    !account.desktopSound || account.desktopSound === "true";
  const accountMelody = savedMelody(account.desktopNotificationSound) ?? "Bing";
  const channelEnabled =
    channel.desktopSound === "on"
      ? true
      : channel.desktopSound === "off"
        ? false
        : undefined;
  const channelMelody = savedMelody(channel.desktopNotificationSound);
  return {
    enabled: channelEnabled ?? accountEnabled,
    melody: channelMelody ?? accountMelody,
    account: { enabled: accountEnabled, melody: accountMelody },
    inherited: channelEnabled === undefined && channelMelody === undefined,
  };
}
