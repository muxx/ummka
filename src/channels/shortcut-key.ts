import {
  hasPrimaryShortcutModifier,
  targetPlatform,
} from "../build-platform.ts";
import { zoomKey } from "../desktop/zoom-key.ts";

// On Dvorak, physical B and I are X and C. Keep native editing commands.
const editingKeys = new Set(["a", "c", "v", "x", "y", "z"]);

export function shortcutKey(
  event: KeyboardEvent,
  scope: "composer" | "workspace",
) {
  const key = event.key.toLowerCase();
  if (scope === "composer") {
    if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey) {
      if (["x", "7", "8", "9"].includes(key)) return key;
      if (/^Digit[789]$/.test(event.code)) return event.code.slice(5);
    }
    if (hasPrimaryShortcutModifier(event)) {
      if (
        !event.shiftKey &&
        (event.altKey ? ["c", "k", "e", "t", "p"].includes(key) : key === "u")
      )
        return key;
      if (!event.altKey && event.shiftKey) {
        if (["e", "v", "z"].includes(key)) return key;
        if (key === "|" || key === "\\" || event.code === "Backslash")
          return "\\";
      }
    }
  }
  if (!/^Key[A-Z]$/.test(event.code)) return key;
  if (!event.altKey && !event.shiftKey) {
    if (scope === "composer" && (key === "b" || key === "i")) return key;
    // On Dvorak, Ctrl+G uses physical U. Keep it out of the file picker.
    if (event.code === "KeyU" && /^\p{Script=Latin}$/u.test(key)) return key;
    if (key === "k" || key === "/" || key === ",") return key;
    const target = event.target;
    if (
      editingKeys.has(key) &&
      target instanceof HTMLElement &&
      (target.matches("input, textarea") || target.isContentEditable)
    )
      return key;
    if (key === "c" && window.getSelection()?.isCollapsed === false) return key;
    // Control+O on macOS is Insert Newline, even on physical I (Dvorak Left).
    if (
      (event.code === "KeyB" || event.code === "KeyI") &&
      !hasPrimaryShortcutModifier(event)
    )
      return key;
  }
  if (event.shiftKey && key === "v") return key;
  if (key === "p" && hasPreviewModifiers(event)) return key;
  return event.code.slice(3).toLowerCase();
}

export function hasPreviewModifiers(event: KeyboardEvent) {
  return (
    event.ctrlKey !== event.metaKey &&
    ((event.metaKey && event.shiftKey && !event.altKey) ||
      ((event.ctrlKey || hasPrimaryShortcutModifier(event)) &&
        event.altKey &&
        !event.shiftKey))
  );
}

// Punctuation can move to another physical key (e.g. comma on M).
// Keep Latin letters on remapped layouts available for their own commands.
export function punctuationKey(event: KeyboardEvent, key: "," | "/") {
  // The Linux host clears the position for Ctrl with Neo or AltGr.
  // A translated slash or comma from that layer is ordinary input.
  if (
    targetPlatform === "linux" &&
    (!event.code || event.code === "Unidentified")
  )
    return false;
  if (zoomKey(event)) return false;
  return (
    event.key === key ||
    (event.code === (key === "," ? "Comma" : "Slash") &&
      !/^\p{Script=Latin}$/u.test(event.key))
  );
}

export function isShortcutHelp(event: KeyboardEvent) {
  return (
    !event.defaultPrevented &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    hasPrimaryShortcutModifier(event) &&
    !event.altKey &&
    (!event.shiftKey ||
      (event.key === "/" && event.code.startsWith("Digit"))) &&
    !event.getModifierState("AltGraph") &&
    punctuationKey(event, "/")
  );
}
