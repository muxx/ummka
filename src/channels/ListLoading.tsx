import { type Ref, useContext, useLayoutEffect, useState } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import { collectionCopy } from "./collection-copy.ts";
import { PanelState } from "./PanelState.tsx";
import { PaneVisible } from "./pane-visible.ts";
import {
  useDelayedVisibility,
  type VisibilityTrigger,
} from "./use-delayed-visibility.ts";
import { useListHeaderFit } from "./use-list-header-fit.ts";
import "./list-loading.css";

export function ListLoading({
  message,
  active = true,
  ref,
}: {
  message: string;
  active?: boolean;
  ref?: Ref<HTMLDivElement>;
}) {
  const paneVisible = useContext(PaneVisible);
  const visible = useDelayedVisibility(paneVisible && active);
  return <LoadingStatus visible={visible} message={message} ref={ref} />;
}

export function LoadingStatus({
  visible,
  message,
  ref,
}: {
  visible: boolean;
  message: string;
  ref?: Ref<HTMLDivElement>;
}) {
  // Keep the focus target and live region mounted before the caption appears.
  return (
    <PanelState
      ref={ref}
      className="list-loading"
      variant="pending"
      quiet={!visible}
      role="status"
      message={visible ? message : ""}
    />
  );
}

// A reversed CSS transition shortens the fade when a request finishes mid-entry.
function fadeProgress(node: HTMLElement, setFading: (value: boolean) => void) {
  const motion = window.matchMedia?.("(prefers-reduced-motion: no-preference)");
  if (!motion || !node.animate) return;

  let fade = motion.matches
    ? node.animate({ opacity: [0, 1] }, { duration: 240, fill: "both" })
    : undefined;
  const stop = () => {
    motion.removeEventListener?.("change", stop);
    fade?.cancel();
    fade = undefined;
    setFading(false);
  };
  if (fade) motion.addEventListener?.("change", stop);
  return () => {
    const opacity = fade
      ? (fade.effect?.getComputedTiming?.().progress ?? 0)
      : 1;
    stop();
    if (!node.isConnected || !motion.matches || !opacity) return;
    setFading(true);
    fade = node.animate(
      { opacity: [opacity, 0] },
      { duration: 160, fill: "backwards" },
    );
    motion.addEventListener?.("change", stop);
    fade.onfinish = stop;
  };
}

type RefreshProps = {
  active: VisibilityTrigger;
  language: EntryLanguage;
  history?: boolean;
};

export function ListRefresh(props: RefreshProps) {
  // Leaving the pane ends its animation as well as its timer.
  const visible = useContext(PaneVisible);
  return visible ? <VisibleListRefresh {...props} /> : null;
}

export function useListRefreshVisibility(active: VisibilityTrigger) {
  return useDelayedVisibility(active, 5_000);
}

function VisibleListRefresh({ active, language, history }: RefreshProps) {
  const visible = useListRefreshVisibility(active);
  const [fading, setFading] = useState(false);
  const displayed = visible || fading;
  const indicator = useListHeaderFit<HTMLSpanElement>(displayed, language);
  const text = collectionCopy[language];
  useLayoutEffect(() => {
    if (visible && indicator.current)
      return fadeProgress(indicator.current, setFading);
  }, [visible, indicator]);

  return (
    <>
      <span className="list-announcement" role="status">
        {visible && (history ? text.updatingHistory : text.updatingList)}
      </span>
      <span
        ref={indicator}
        className="list-refresh"
        data-history={history || undefined}
        aria-hidden="true"
        data-visible={visible || undefined}
        data-fading={fading || undefined}
      >
        <span className="list-refresh__label">
          {(!history || displayed) && text.updating}
        </span>
      </span>
    </>
  );
}
