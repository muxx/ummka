// Closing a native dialog with a pointer can collapse the selection
// of the textarea that opened it, even when the browser restores focus.
export function preserveComposerSelection(opener: HTMLElement | null) {
  if (!(opener instanceof HTMLTextAreaElement)) return;
  const { value, selectionStart, selectionEnd, selectionDirection } = opener;
  return () => {
    if (opener.isConnected && opener.value === value)
      opener.setSelectionRange(
        selectionStart,
        selectionEnd,
        selectionDirection,
      );
  };
}
