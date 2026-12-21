export function nodeCenter(xml: string, matches: (node: string) => boolean) {
  for (const node of xml.match(/<node\b[^>]*>/gu) ?? []) {
    if (!matches(node)) continue;
    const bounds = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/u.exec(node);
    if (bounds) {
      const [left, top, right, bottom] = bounds.slice(1).map(Number) as [
        number,
        number,
        number,
        number,
      ];
      return [
        String(Math.floor((left + right) / 2)),
        String(Math.floor((top + bottom) / 2)),
      ];
    }
  }
  return null;
}
