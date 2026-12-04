// ISO components sort in calendar order. Start at the latest possible matching
// date so a prefix from a previous year doesn't scan intervening years.
export function searchDays(prefix: string, today: string) {
  const pattern = "9999-99-99";
  if (
    !/^\d{0,4}(?:-\d{0,2}(?:-\d{0,2})?)?$/.test(prefix) ||
    !pattern.startsWith(prefix.replace(/\d/g, "9"))
  )
    return [];
  const bound = prefix + pattern.slice(prefix.length);
  const [year, month, day] = (bound < today ? bound : today)
    .split("-")
    .map(Number);
  const cursor = new Date(0);
  cursor.setUTCFullYear(year, Math.min(12, month), 0);
  cursor.setUTCDate(Math.min(cursor.getUTCDate(), day));
  const result: string[] = [];
  while (result.length < 6 && cursor.getUTCFullYear() >= 1) {
    const iso = cursor.toISOString().slice(0, 10);
    if (!iso.startsWith(prefix)) break;
    result.push(iso);
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return result;
}
