import {
  hasPrimaryShortcutModifier,
  targetPlatform,
} from "../build-platform.ts";

// GTK clears the position for Ctrl with Neo or AltGr. WebKitGTK can
// otherwise present a level-three symbol as an ordinary shortcut.
function strippedPosition(event: KeyboardEvent) {
  return (
    targetPlatform === "linux" &&
    event.ctrlKey &&
    (!event.code || event.code === "Unidentified")
  );
}

function nonLatinLetter(key: string) {
  return /^\p{Letter}$/u.test(key) && !/^\p{Script=Latin}$/u.test(key);
}

// On Dvorak, physical B and I are X and C. Keep native editing commands.
const editingKeys = new Set(["a", "c", "v", "x", "y", "z"]);

export function shortcutKey(
  event: KeyboardEvent,
  scope: "composer" | "workspace",
) {
  const key = event.key.toLowerCase();
  if (key.length === 1 && strippedPosition(event)) return "";
  if (scope === "composer") {
    if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey) {
      if (["x", "7", "8", "9"].includes(key)) return key;
      if (/^Digit[789]$/.test(event.code)) return event.code.slice(5);
    }
    if (hasPrimaryShortcutModifier(event)) {
      if (!event.altKey && !event.shiftKey && key === "u") return key;
      if (
        event.altKey &&
        !event.shiftKey &&
        ["c", "k", "e", "t", "p"].includes(key)
      )
        return key;
      if (
        !event.altKey &&
        event.shiftKey &&
        (key === "|" ||
          key === "\\" ||
          // Shift+Backslash produces punctuation on German and Kazakh
          // layouts or a local letter on Ukrainian. Keep UK tilde free.
          (event.code === "Backslash" &&
            (/^\p{Punctuation}$/u.test(key) || nonLatinLetter(key))))
      )
        return "\\";
    }
    // Preserve printable ASCII on remapped layouts. Existing preview and
    // plain B/I/K commands also accept their physical positions (RFC 1179).
    if (
      (event.altKey || event.shiftKey || event.code === "KeyU") &&
      /^[ -~]$/.test(key) &&
      !(event.code === "KeyP" && hasPreviewModifiers(event))
    )
      return key;
  }
  if (!/^Key[A-Z]$/.test(event.code)) return key;
  if (!event.altKey && !event.shiftKey) {
    if (scope === "composer" && (key === "b" || key === "i")) return key;
    if (key === "k" || key === "/" || key === "," || key === "[") return key;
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
export function punctuationKey(event: KeyboardEvent, key: "," | "/" | "[") {
  if (strippedPosition(event)) return false;
  if (event.key === key) return true;
  if (event.shiftKey) return false;
  // Russian Slash produces a period, Kazakh a numero sign. On German and French layouts
  // keep minus (zoom) and exclamation available on that same key.
  if (
    key === "/" &&
    event.code === "Slash" &&
    (event.key === "." || event.key === "№")
  )
    return true;
  return (
    event.code === { ",": "Comma", "/": "Slash", "[": "BracketLeft" }[key] &&
    nonLatinLetter(event.key)
  );
}

export function isShortcutHelp(event: KeyboardEvent) {
  return (
    !event.defaultPrevented &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    hasPrimaryShortcutModifier(event) &&
    !event.altKey &&
    !(event.shiftKey && event.code === "Backslash") &&
    !event.getModifierState("AltGraph") &&
    punctuationKey(event, "/")
  );
}
