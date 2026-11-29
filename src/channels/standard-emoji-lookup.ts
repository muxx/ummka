import { useSyncExternalStore } from "react";

type EmojiLookup =
  typeof import("../mattermost/standard-emoji.ts").findStandardEmoji;
let emojiLookup: EmojiLookup | undefined;
let emojiLoad: "idle" | "pending" | "settled" = "idle";
const emojiListeners = new Set<() => void>();

function settleEmojiLoad(lookup?: EmojiLookup) {
  emojiLoad = "settled";
  emojiLookup = lookup;
  if (lookup) for (const changed of emojiListeners) changed();
  emojiListeners.clear();
}

function subscribeEmoji(listener: () => void) {
  if (emojiLoad === "settled") return () => {};
  emojiListeners.add(listener);
  if (emojiLoad === "idle") {
    emojiLoad = "pending";
    void import("../mattermost/standard-emoji.ts").then(
      ({ findStandardEmoji }) => settleEmojiLoad(findStandardEmoji),
      (cause: unknown) => {
        settleEmojiLoad();
        console.error(
          "Could not load the bundled standard emoji catalog",
          cause,
        );
      },
    );
  }
  return () => emojiListeners.delete(listener);
}

export function useStandardEmojiLookup() {
  return useSyncExternalStore(subscribeEmoji, () => emojiLookup);
}
