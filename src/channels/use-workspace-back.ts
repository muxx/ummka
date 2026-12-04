import { onBackButtonPress } from "@tauri-apps/api/app";
import { useEffect, useEffectEvent } from "react";

import { isAndroid } from "../build-platform.ts";
import { useInstallingUpdate } from "../updates/AppUpdates.tsx";

// An open workspace modal owns Back even when its focused submit button was removed.
function openDialog() {
  const dialogs = Array.from(
    document.querySelectorAll<HTMLDialogElement>("dialog[open]"),
  );
  return (
    dialogs.find((dialog) => dialog.contains(document.activeElement)) ??
    dialogs.at(-1)
  );
}

export function useWorkspaceBack(
  modal: boolean | { opener: HTMLElement; close: () => void },
  back: (() => void) | null,
  nativeBack = back,
) {
  const installing = useInstallingUpdate();
  const active =
    installing ||
    Boolean(modal) ||
    back !== null ||
    (isAndroid && nativeBack !== null);
  const handle = useEffectEvent((action: "escape" | "native") => {
    if (installing) return true;
    const dialog = openDialog();
    // An inline attachment opened inside an editor owns Back before its parent.
    if (
      typeof modal === "object" &&
      (!dialog || dialog.contains(modal.opener))
    ) {
      modal.close();
      return true;
    }
    if (dialog) {
      dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
      return true;
    }
    const run = action === "native" ? nativeBack : back;
    if (modal || !run) return false;
    run();
    return true;
  });
  useEffect(() => {
    if (!active) return;
    let listening = true;
    const listener = isAndroid
      ? onBackButtonPress(() => {
          if (listening) handle("native");
        })
      : undefined;
    function handleEscape(event: KeyboardEvent) {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.isComposing &&
        handle("escape")
      )
        event.preventDefault();
    }
    window.addEventListener("keydown", handleEscape);
    return () => {
      listening = false;
      window.removeEventListener("keydown", handleEscape);
      void listener?.then((subscription) => subscription.unregister());
    };
  }, [active]);
}
