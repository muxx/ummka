import { onBackButtonPress } from "@tauri-apps/api/app";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent } from "react";
import {
  isAndroid,
  isDesktop,
  isMobile,
  targetPlatform,
  usesCommandKey,
} from "../build-platform.ts";
import { openDialog } from "../controls/open-dialog.ts";
import { useInstallingUpdate } from "../updates/AppUpdates.tsx";
import { punctuationKey } from "./shortcut-key.ts";

export function useWorkspaceBack(
  modal: boolean | { opener: HTMLElement; close: () => void },
  back: (() => void) | null,
  nativeBack = back,
  globalBack: (() => void) | null = null,
  edgeIcon: "list" | "back" = "back",
) {
  const installing = useInstallingUpdate();
  const active =
    installing ||
    Boolean(modal) ||
    globalBack !== null ||
    back !== null ||
    (isMobile && nativeBack !== null);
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
  const navigate = useEffectEvent(() => {
    if (!installing && !modal && !openDialog()) globalBack?.();
  });
  const nativeMouse =
    globalBack !== null && (usesCommandKey || targetPlatform === "linux");
  useEffect(() => {
    if (!nativeMouse) return;
    let live = true;
    const stop = listen(
      "desktop-mouse-back",
      () => {
        if (live) navigate();
      },
      { target: { kind: "Webview", label: "main" } },
    ).catch(() => undefined);
    return () => {
      live = false;
      void stop.then((unlisten) => unlisten?.());
    };
  }, [nativeMouse]);
  const edge = modal ? "back" : nativeBack && edgeIcon;
  const onEdge = useEffectEvent(() => handle("native"));
  useEffect(() => {
    if (targetPlatform !== "ios" || !edge) return;
    const root = document.documentElement;
    root.dataset.iosBack = edge;
    const go = () => onEdge();
    window.addEventListener("ummka-edge-back", go);
    return () => {
      delete root.dataset.iosBack;
      window.removeEventListener("ummka-edge-back", go);
    };
  }, [edge]);
  useEffect(() => {
    if (!active) return;
    let listening = true;
    const listener = isAndroid
      ? onBackButtonPress(() => {
          if (listening) handle("native");
        })
      : undefined;
    function handleKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229)
        return;
      if (event.key === "Escape") {
        if (handle("escape")) event.preventDefault();
        return;
      }
      if (isAndroid || event.ctrlKey || event.shiftKey) return;
      const matches =
        usesCommandKey || targetPlatform === "ios"
          ? event.metaKey && !event.altKey && punctuationKey(event, "[")
          : event.altKey && !event.metaKey && event.key === "ArrowLeft";
      if (!matches) return;
      event.preventDefault();
      if (!event.repeat) navigate();
    }
    function handleMouse(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 3) return;
      event.preventDefault();
      navigate();
    }
    window.addEventListener("keydown", handleKey);
    if (isDesktop) window.addEventListener("mouseup", handleMouse);
    return () => {
      listening = false;
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("mouseup", handleMouse);

      void listener?.then((subscription) => subscription.unregister());
    };
  }, [active]);
}
