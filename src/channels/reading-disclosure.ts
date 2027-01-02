import {
  createContext,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useContext,
  useLayoutEffect,
  useRef,
} from "react";
import { iosLayoutHeight } from "../appearance/ios-viewport.ts";
import { targetPlatform } from "../build-platform.ts";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { setTimelineScrollTop } from "./timeline-viewport.ts";
import "./reading-disclosure.css";

export function disclosureWindowHeight() {
  return targetPlatform === "ios"
    ? iosLayoutHeight(window)
    : window.innerHeight;
}

export const disclosureControls =
  "a[href], button, input, select, textarea, [tabindex]";

function disclosureAction(link: HTMLAnchorElement, expanded: boolean) {
  return link
    .closest("[data-published-disclosure]")
    ?.querySelector<HTMLButtonElement>(
      `[data-published-disclosure-action][aria-expanded=${expanded}]`,
    );
}

export function isReadingLinkExpanded(link: HTMLAnchorElement) {
  return Boolean(disclosureAction(link, true));
}

export function revealReadingLink(
  link: HTMLAnchorElement,
  wasExpanded = false,
) {
  if (
    !wasExpanded &&
    !link.closest(
      "[data-post-disclosure-clipped], [data-card-disclosure-clipped]",
    )
  )
    return false;
  const action = disclosureAction(link, false);
  if (!action) return false;
  // Follow the same focus and scroll transition as a manual expansion.
  action.click();
  return true;
}

export type DisclosurePosition = {
  pane: HTMLElement;
  anchor: HTMLElement;
  top: number;
};

export function restoreDisclosurePosition(place: DisclosurePosition) {
  if (place.pane.contains(place.anchor))
    setTimelineScrollTop(
      place.pane,
      place.pane.scrollTop +
        place.anchor.getBoundingClientRect().top -
        place.top,
    );
}

export type TimelineLayoutScroll = {
  disclosure(place: DisclosurePosition): void;
  disclosureResized?(): void;
};

export const TimelineLayoutScrollOwner = createContext<
  TimelineLayoutScroll | undefined
>(undefined);

export function useDisclosureTransition(
  expanded: boolean,
  setExpanded: (expanded: boolean) => void,
  clipping?: {
    viewport: RefObject<HTMLElement | null>;
    content: RefObject<HTMLElement | null>;
    clipped: string;
    height: number | null;
    actionVisible: boolean;
  },
) {
  const owner = useContext(TimelineLayoutScrollOwner);
  const height = clipping?.height;
  const actionVisible = clipping?.actionVisible;
  const previous = useRef({ height, actionVisible });
  const next = useRef<HTMLElement | undefined>(undefined);
  const position = useRef<(DisclosurePosition & { expanded: boolean }) | null>(
    null,
  );

  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = { height, actionVisible };
    const place = position.current;
    if (place?.expanded === expanded) {
      position.current = null;
      (owner?.disclosure ?? restoreDisclosurePosition)(place);
    } else if (
      before.height !== height ||
      before.actionVisible !== actionVisible
    ) {
      // The row observer can run a frame after the disclosure commits.
      owner?.disclosureResized?.();
    }
  }, [expanded, owner, height, actionVisible]);

  return {
    onClick(event: MouseEvent<HTMLButtonElement>) {
      event.stopPropagation();
      const action = event.currentTarget;
      const anchor = expanded ? action : (clipping?.viewport.current ?? action);
      const pane = action.closest<HTMLElement>(".timeline-scroll");
      position.current =
        anchor && pane
          ? {
              pane,
              anchor,
              top: anchor.getBoundingClientRect().top,
              expanded: !expanded,
            }
          : null;
      next.current =
        expanded || !clipping
          ? undefined
          : Array.from(
              clipping.content.current?.querySelectorAll<HTMLElement>(
                disclosureControls,
              ) ?? [],
            ).find(
              (control) =>
                control.closest(`[${clipping.clipped}]`) &&
                // Older WebViews hold clipped controls at -1 until expansion.
                (control.tabIndex >= 0 ||
                  Number(control.dataset.disclosureTab) >= 0) &&
                !control.matches(":disabled") &&
                !control.closest(
                  `[inert]:not([${clipping.clipped}]), [hidden]`,
                ),
            );
      action.focus({ preventScroll: true });
      setExpanded(!expanded);
    },
    onBlur() {
      next.current = undefined;
    },
    onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
      guardButtonActivation(event);
      if (event.key !== "Tab" || event.shiftKey) return;
      const target = next.current;
      next.current = undefined;
      if (!target?.isConnected || target.closest("[inert], [hidden]")) return;
      event.preventDefault();
      target.focus();
    },
  };
}
