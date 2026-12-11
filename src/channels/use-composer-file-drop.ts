import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { hasComposerFileDrop } from "../build-platform.ts";

type FileDrop =
  | { kind: "hover"; x: number; y: number }
  | { kind: "drop"; x: number; y: number; token: string }
  | { kind: "leave" };

export function useComposerFileDrop(
  enabled: boolean,
  accept: (token: string) => void,
) {
  const box = useRef<HTMLDivElement>(null);
  const [hovering, setHovering] = useState(false);
  const receive = useEffectEvent((event: FileDrop) => {
    const bounds = box.current?.getBoundingClientRect();
    const inside =
      enabled &&
      event.kind !== "leave" &&
      bounds &&
      event.x >= bounds.left &&
      event.x < bounds.right &&
      event.y >= bounds.top &&
      event.y < bounds.bottom &&
      box.current?.contains(document.elementFromPoint(event.x, event.y));
    setHovering(Boolean(inside && event.kind === "hover"));
    if (inside && event.kind === "drop") accept(event.token);
  });

  useEffect(() => {
    if (!hasComposerFileDrop || !enabled || !isTauri()) return;
    let active = true;
    const subscription = listen<FileDrop>(
      "composer-file-drop",
      ({ payload }) => {
        if (active) receive(payload);
      },
      { target: { kind: "Webview", label: "main" } },
    );
    return () => {
      active = false;
      setHovering(false);
      void subscription.then((unlisten) => unlisten());
    };
  }, [enabled]);

  return { box, hovering: enabled && hovering };
}
