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

  const melodyFor = (sound: string | undefined) =>
    notificationSounds.find((name) => name.toLowerCase() === sound);

  function play(sound: string | undefined) {
    const melody = melodyFor(sound);
    if (!melody || !available()) return;
    nextSoundAt = performance.now() + 3000;
    void player
      .play(melody)
      .catch(() => console.warn("Could not play the notification sound"));
  }

  async function submit(
    systemSound: string | undefined,
    post: (sound?: string) => Promise<boolean>,
  ) {
    if (!melodyFor(systemSound) || !available()) return post();
    // The OS plays during submission. Reserve the interval across accounts.
    submittingSystemSound = true;
    try {
      const accepted = await post(systemSound);
      if (accepted) nextSoundAt = performance.now() + 3000;
      return accepted;
    } finally {
      submittingSystemSound = false;
    }
  }

  return { play, submit };
}
