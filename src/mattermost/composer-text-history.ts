const sent = new WeakMap<object, readonly { id: string; text: string }[]>();

export function rememberComposerText(
  account: object,
  text: string,
  id: string,
) {
  const prior = sent.get(account) ?? [];
  if (text.trim() && !prior.some((entry) => entry.id === id))
    sent.set(account, [...prior.slice(-99), { id, text }]);
}
export function composerTextHistory(account: object) {
  return sent.get(account)?.map((entry) => entry.text);
}
