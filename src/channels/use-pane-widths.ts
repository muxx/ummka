import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { isIPad, targetPlatform } from "../build-platform.ts";
import {
  devicePaneWidths,
  type PaneWidthChoices,
  type PaneWidthKey,
  type PaneWidthMode,
  paneGeometry,
} from "./pane-widths.ts";

export function usePaneWidths(
  frame: RefObject<HTMLElement | null>,
  mode: PaneWidthMode,
) {
  const [stacked, setStacked] = useState(false);
  const [width, setWidth] = useState(0);
  const [choices, setChoices] = useState<PaneWidthChoices>({});
  const [preview, setPreview] = useState<{
    key: PaneWidthKey;
    width: number;
  }>();
  const storageSequence = useRef(0);
  const [storageFailure, setStorageFailure] = useState<number>();
  const [expanded, setExpanded] = useState({ right: false, thread: true });

  useLayoutEffect(() => {
    const node = frame.current;
    if (!node) return;
    function restore(event?: StorageEvent) {
      if (event?.key && !event.key.startsWith("ummka.layout.width.")) return;
      try {
        setChoices(devicePaneWidths(window.localStorage).read());
        setStorageFailure(undefined);
      } catch {
        setStorageFailure(++storageSequence.current);
      }
    }
    const root = node.ownerDocument.documentElement;
    const measure = () => {
      setWidth(node.clientWidth);
      if (targetPlatform === "ios")
        setStacked(root.hasAttribute("data-ios-low"));
    };
    const toolbar =
      targetPlatform === "ios" ? new MutationObserver(measure) : undefined;
    toolbar?.observe(root, { attributeFilter: ["data-ios-low"] });
    const observer = new ResizeObserver(measure);
    measure();
    restore();
    observer.observe(node);
    window.addEventListener("storage", restore);
    return () => {
      observer.disconnect();
      toolbar?.disconnect();
      window.removeEventListener("storage", restore);
    };
  }, [frame]);

  const panelKey = mode === "thread" ? "thread" : "right";
  const geometry = paneGeometry(
    width,
    preview ? { ...choices, [preview.key]: preview.width } : choices,
    mode,
    stacked && (isIPad() ? "ipad" : "phone"),
  );
  function save(key: PaneWidthKey, width: number | null) {
    setPreview(undefined);
    setChoices((old) => {
      const next = { ...old };
      if (width === null) delete next[key];
      else next[key] = width;
      return next;
    });
    try {
      devicePaneWidths(window.localStorage).set(key, width);
      setStorageFailure(undefined);
    } catch {
      setStorageFailure(++storageSequence.current);
    }
  }
  return {
    geometry,
    shortWindow: stacked,
    panelKey,
    storageFailure,
    expanded: expanded[panelKey],
    toggleExpanded: () =>
      setExpanded((old) => ({ ...old, [panelKey]: !old[panelKey] })),
    setPreview,
    save,
  } as const;
}
