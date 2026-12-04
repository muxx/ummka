export function nextSuggestionIndex(
  key: string,
  selected: number,
  count: number,
) {
  if (!count) return null;
  if (key === "ArrowDown") return (selected + 1) % count;
  if (key === "ArrowUp") return selected <= 0 ? count - 1 : selected - 1;
  return null;
}
