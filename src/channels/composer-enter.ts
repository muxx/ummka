import type { SidebarPreferences } from "../mattermost/workspace-preferences.ts";

type ComposerKey = Pick<
  KeyboardEvent,
  | "key"
  | "keyCode"
  | "ctrlKey"
  | "metaKey"
  | "shiftKey"
  | "altKey"
  | "isComposing"
  | "defaultPrevented"
>;

type Field = {
  message: string;
  caret: number;
  platform: string;
  preferences: SidebarPreferences["composerKeys"];
  /** Only the main channel field supplies the time since its last channel change. */
  millisecondsSinceChannelSwitch?: number;
};

type EnterDecision =
  | { kind: "native" }
  | { kind: "ignore" }
  | { kind: "submit"; message: string };

export function inComposerCodeBlock(message: string, caret: number) {
  // The WebApp counts line-start fences before the caret, including a language tag.
  const fences = message.slice(0, caret).match(/^```/gm);
  return Boolean(fences && fences.length % 2 === 1);
}

export function composerEnter(event: ComposerKey, field: Field): EnterDecision {
  const { message, caret, preferences, millisecondsSinceChannelSwitch } = field;
  const ios = field.platform === "ios";
  if (
    event.key !== "Enter" ||
    field.platform === "android" ||
    (ios && (!event.metaKey || event.ctrlKey)) ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.defaultPrevented ||
    event.shiftKey ||
    event.altKey
  )
    return { kind: "native" };

  const switching =
    millisecondsSinceChannelSwitch !== undefined &&
    millisecondsSinceChannelSwitch >= 0 &&
    millisecondsSinceChannelSwitch <= 500;

  // Command+Return sends the text as typed, regardless of desktop preferences.
  if (ios) return switching ? { kind: "ignore" } : { kind: "submit", message };
  if (!preferences) return { kind: "native" };
  if (switching) return { kind: "ignore" };

  const modified = event.ctrlKey || event.metaKey;
  if (preferences.sendOnCtrlEnter && !modified) return { kind: "native" };
  if (preferences.sendOnCtrlEnter || preferences.codeBlockOnCtrlEnter) {
    if (inComposerCodeBlock(message, caret)) {
      if (!modified) return { kind: "native" };
      const lines = message.split("\n").filter((line) => line.trim() !== "");
      if (lines.length > 1 && !lines.at(-1)?.includes("```"))
        return {
          kind: "submit",
          message: message + (message.endsWith("\n") ? "```" : "\n```"),
        };
    }
  }
  return { kind: "submit", message };
}
