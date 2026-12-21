export function shortcutKey({
  key,
  code,
}: Pick<KeyboardEvent, "key" | "code">) {
  // On Dvorak, physical B and I are X and C. Preserve cut and copy.
  if (/^[a-z]$/i.test(key) || !/^Key[A-Z]$/.test(code))
    return key.toLowerCase();
  return code.slice(3).toLowerCase();
}
