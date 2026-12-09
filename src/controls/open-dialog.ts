// Native commands can arrive after focus has left the modal for the system menu.
export function openDialog() {
  const focused =
    document.activeElement?.closest<HTMLDialogElement>("dialog[open]");
  if (focused) return focused;
  const dialogs = document.querySelectorAll<HTMLDialogElement>("dialog[open]");
  return dialogs.item(dialogs.length - 1);
}

export function watchDialogs(update: () => void) {
  const observer = new MutationObserver(update);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributeFilter: ["open", "data-presentation", "data-layout"],
  });
  return () => observer.disconnect();
}

export function hasOpenScreenDialog() {
  return Boolean(
    document.querySelector(
      'dialog[open][data-layout="screen"], dialog[open][data-presentation="screen"]:not([data-layout])',
    ),
  );
}
