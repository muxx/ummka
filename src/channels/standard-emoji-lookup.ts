import { useSyncExternalStore } from "react";

type EmojiLookup =
  typeof import("../mattermost/standard-emoji.ts").findStandardEmoji;
let emojiLookup: EmojiLookup | null | undefined;
let emojiLoad: "idle" | "pending" | "settled" = "idle";
const emojiListeners = new Set<() => void>();

function settleEmojiLoad(lookup: EmojiLookup | null) {
  emojiLoad = "settled";
  emojiLookup = lookup;
  for (const changed of emojiListeners) changed();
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
        settleEmojiLoad(null);
        console.error(
          "Could not load the bundled standard emoji catalog",
          cause,
        );
      },
    );
  }
  return () => emojiListeners.delete(listener);
}

// Undefined while loading, null after a failed catalog load.
export function useStandardEmojiLookupState() {
  return useSyncExternalStore(subscribeEmoji, () => emojiLookup);
}

export function useStandardEmojiLookup() {
  return useStandardEmojiLookupState() ?? undefined;
}
