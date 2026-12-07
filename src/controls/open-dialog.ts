// Native commands can arrive after focus has left the modal for the system menu.
export function openDialog() {
  const focused =
    document.activeElement?.closest<HTMLDialogElement>("dialog[open]");
  if (focused) return focused;
  const dialogs = document.querySelectorAll<HTMLDialogElement>("dialog[open]");
  return dialogs.item(dialogs.length - 1);
}
