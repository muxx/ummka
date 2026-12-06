import {
  createNotificationSoundPreview,
  notificationSounds,
} from "../channels/notification-sounds.ts";

/** All accounts in one desktop client share Mattermost Desktop's three-second sound interval. */
export function desktopNotificationAudio() {
  const player = createNotificationSoundPreview();
  let nextSoundAt = -Infinity;
  let submittingSystemSound = false;
  const available = () =>
    !submittingSystemSound && performance.now() >= nextSoundAt;

  return async (
    sound: string | undefined,
    playInApp: boolean,
    submit: (systemSound?: string) => Promise<boolean>,
    mayStillPlay: () => Promise<boolean>,
  ): Promise<boolean> => {
    const melody = notificationSounds.find(
      (name) => name.toLowerCase() === sound,
    );
    if (!melody || !available()) return submit();

    if (playInApp) {
      const accepted = await submit();
      if (accepted && available() && (await mayStillPlay()) && available()) {
        // Another account may have played while we were checking permission.
        nextSoundAt = performance.now() + 3000;
        void player
          .play(melody)
          .catch(() => console.warn("Could not play the notification sound"));
      }
      return accepted;
    }

    // The OS plays during submission. Reserve the interval across accounts.
    submittingSystemSound = true;
    try {
      const accepted = await submit(sound);
      if (accepted) nextSoundAt = performance.now() + 3000;
      return accepted;
    } finally {
      submittingSystemSound = false;
    }
  };
}
