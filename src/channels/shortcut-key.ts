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
    if (key === "k" || editingKeys.has(key)) return key;
  }
  if (event.shiftKey && !event.altKey && key === "v") return key;
  if (key === "p" && hasPreviewModifiers(event)) return key;
  return event.code.slice(3).toLowerCase();
}

export function hasPreviewModifiers(event: KeyboardEvent) {
  return (event.metaKey && event.shiftKey) || (event.ctrlKey && event.altKey);
}
