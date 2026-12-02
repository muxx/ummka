import {
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { isMobile } from "../build-platform.ts";
import { isDialogBackdrop, WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { capturePostBodyFocus } from "./PostBodyDisclosure.tsx";
import { ReactionParticipantProfile } from "./ReactionParticipantProfile.tsx";
import type { ReactionProfileDestination } from "./use-published-reactions.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { authorsFor } from "./warm-author-profiles.ts";

export type ProfileTriggerScope = {
  account: WorkspaceConnection;
  route: string;
  userId: string;
  online: boolean;
  destination: ReactionProfileDestination;
  dialog: (element: HTMLDialogElement | null) => void;
};

const noSubscribe = () => () => {};

type ProfileTriggerSource = {
  key: string;
  element: RefObject<HTMLElement | null>;
  fallback?: RefObject<HTMLElement | null>;
  anchored?: boolean;
};

export function useProfileTrigger(
  id: string | undefined,
  scope: ProfileTriggerScope | null,
  locale: EntryLanguage,
  source?: ProfileTriggerSource,
) {
  const [opening, setOpening] = useState<{
    account: WorkspaceConnection;
    id: string;
    route: string;
    origin: HTMLButtonElement | null;
    key: string;
  }>();
  const key = source?.key ?? id;
  const inScope =
    scope !== null &&
    !scope.account.lifetime.aborted &&
    opening?.account === scope.account &&
    opening.route === scope.route &&
    opening.key === key;
  const authors = scope ? authorsFor(scope.account) : undefined;
  const observedId = id ?? (inScope ? opening.id : undefined);
  const denied = useCallback(
    () => !!observedId && authors?.isDenied(observedId) === true,
    [authors, observedId],
  );
  const sourceDenied = useSyncExternalStore(
    authors?.subscribe ?? noSubscribe,
    denied,
  );
  const canOpen =
    scope && id && !sourceDenied && (!source?.anchored || scope.online);
  const retainSource = inScope && !canOpen;
  // The confirmed profile can vanish from its trigger before the dialog closes.
  const active = inScope && opening.origin ? opening : undefined;
  useLayoutEffect(() => {
    if (opening && !active && !retainSource) setOpening(undefined);
  }, [opening, active, retainSource]);
  return {
    sourceDenied,
    retainSource,
    open:
      canOpen && key
        ? (element: HTMLButtonElement) => {
            if (!scope.account.lifetime.aborted && !denied())
              setOpening({
                account: scope.account,
                id,
                origin: element,
                route: scope.route,
                key,
              });
          }
        : undefined,
    card:
      active?.origin && scope ? (
        <ParticipantProfileDialog
          origin={active.origin}
          id={active.id}
          scope={scope}
          locale={locale}
          source={source}
          onClose={() =>
            setOpening(retainSource ? { ...active, origin: null } : undefined)
          }
        />
      ) : null,
  };
}

const labels = {
  en: { profile: "Profile", close: "Close" },
  ru: { profile: "Профиль", close: "Закрыть" },
};

function placeCard(dialog: HTMLDialogElement, origin: HTMLElement) {
  const view = window.visualViewport;
  const viewportLeft = view?.offsetLeft ?? 0;
  const viewportTop = view?.offsetTop ?? 0;
  const viewportWidth = view?.width ?? window.innerWidth;
  const viewportHeight = view?.height ?? window.innerHeight;
  const anchor = origin.getBoundingClientRect();
  const gap = 8;
  const leftBound = viewportLeft + gap;
  const rightBound = viewportLeft + viewportWidth - gap;
  const topBound = viewportTop + gap;
  const bottomBound = viewportTop + viewportHeight - gap;
  const width = Math.max(0, Math.min(328, rightBound - leftBound));
  dialog.style.width = `${width}px`;
  dialog.style.left = `${Math.max(leftBound, Math.min(anchor.left, rightBound - width))}px`;
  const body = dialog.querySelector<HTMLElement>(".profile-card-body");
  const details = body?.querySelector<HTMLElement>(".profile-card-details");
  const overflow = details ? details.scrollHeight - details.clientHeight : 0;
  const height = (body?.scrollHeight ?? 0) + overflow + 2;
  const belowTop = Math.max(
    topBound,
    Math.min(anchor.bottom + gap, bottomBound),
  );
  const aboveBottom = Math.max(
    topBound,
    Math.min(anchor.top - gap, bottomBound),
  );
  const below = bottomBound - belowTop;
  const above = aboveBottom - topBound;
  const opensBelow = height <= below || below >= above;
  dialog.style.top = opensBelow ? `${belowTop}px` : "auto";
  dialog.style.bottom = opensBelow
    ? "auto"
    : `${window.innerHeight - aboveBottom}px`;
  dialog.style.maxHeight = `min(72dvh, 620px, ${opensBelow ? below : above}px)`;
}

function ParticipantProfileDialog({
  origin,
  id,
  scope,
  locale,
  source,
  onClose,
}: {
  origin: HTMLButtonElement;
  id: string;
  scope: ProfileTriggerScope;
  locale: EntryLanguage;
  source?: ProfileTriggerSource;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  const pressedBackdrop = useRef(false);
  const register = scope.dialog;
  const sourceRef = source?.element;
  const fallback = source?.fallback;
  const trackAnchor = source?.anchored === true && !isMobile;
  const [wide, setWide] = useState(() => window.innerWidth > 740);
  const anchor = trackAnchor && wide;
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    register(element);
    closeButton.current?.focus({ preventScroll: true });
    return () => {
      const target = origin.isConnected
        ? origin
        : (sourceRef?.current ?? fallback?.current);
      const returnFocus =
        restore.current && target ? capturePostBodyFocus(target) : undefined;
      element.close();
      register(null);
      returnFocus?.();
    };
  }, [origin, register, sourceRef, fallback]);
  useLayoutEffect(() => {
    if (!trackAnchor) return;
    function resize() {
      setWide(window.innerWidth > 740);
    }
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [trackAnchor]);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element || !anchor) return;
    const viewport = window.visualViewport;
    const measure = () => {
      const target =
        sourceRef?.current ?? (origin.isConnected ? origin : fallback?.current);
      if (target?.isConnected) placeCard(element, target);
    };
    const size =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : undefined;
    measure();
    size?.observe(element);
    window.addEventListener("resize", measure);
    viewport?.addEventListener("resize", measure);
    viewport?.addEventListener("scroll", measure);
    return () => {
      size?.disconnect();
      window.removeEventListener("resize", measure);
      viewport?.removeEventListener("resize", measure);
      viewport?.removeEventListener("scroll", measure);
      for (const property of ["width", "left", "top", "bottom", "max-height"])
        element.style.removeProperty(property);
    };
  }, [origin, anchor, sourceRef, fallback]);

  function dismiss() {
    restore.current = true;
    onClose();
  }
  const text = labels[locale];
  return createPortal(
    <WindowDialog
      presentation="task"
      ref={dialog}
      className="directory-join-dialog reaction-profile-dialog"
      data-profile-anchor={anchor || undefined}
      aria-label={text.profile}
      onPointerDown={(event) => {
        pressedBackdrop.current = isDialogBackdrop(event);
      }}
      onPointerCancel={() => {
        pressedBackdrop.current = false;
      }}
      onClick={(event) => {
        const dismissOutside =
          pressedBackdrop.current &&
          event.detail > 0 &&
          isDialogBackdrop(event);
        pressedBackdrop.current = false;
        if (dismissOutside) dismiss();
      }}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <div className="profile-card-controls">
        <button
          type="button"
          ref={closeButton}
          className="directory-join-close"
          aria-label={text.close}
          onClick={dismiss}
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
      <ReactionParticipantProfile
        account={scope.account}
        userId={scope.userId}
        language={locale}
        id={id}
        online={scope.online}
        destination={{
          ...scope.destination,
          choose: (room) => scope.destination.choose(room, origin),
        }}
        dismiss={onClose}
        revoke={onClose}
      />
    </WindowDialog>,
    document.body,
  );
}
