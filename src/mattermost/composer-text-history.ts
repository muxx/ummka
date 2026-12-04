const sent = new WeakMap<object, readonly string[]>();

export function rememberComposerText(account: object, text: string) {
  if (text.trim())
    sent.set(account, [...(sent.get(account) ?? []).slice(-99), text]);
}

export function composerTextHistory(account: object) {
  return sent.get(account);
}
