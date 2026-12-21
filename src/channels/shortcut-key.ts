import { hasPrimaryShortcutModifier } from "../build-platform.ts";

// On Dvorak, physical B and I are X and C. Keep native editing commands.
const editingKeys = new Set(["a", "c", "v", "x", "y", "z"]);

export function shortcutKey(
  event: KeyboardEvent,
  scope: "composer" | "workspace",
) {
  const key = event.key.toLowerCase();
  if (!/^Key[A-Z]$/.test(event.code)) return key;
  if (!event.altKey && !event.shiftKey) {
    if (scope === "composer" && (key === "b" || key === "i")) return key;
    if (key === "k") return key;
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
  return (event.metaKey && event.shiftKey) || (event.ctrlKey && event.altKey);
}
