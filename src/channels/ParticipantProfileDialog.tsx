import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isMobile } from "../build-platform.ts";
import { isDialogBackdrop, WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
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

export function useProfileTrigger(
  id: string | undefined,
  scope: ProfileTriggerScope | null,
  locale: EntryLanguage,
  mentionSource?: { text: string; element: RefObject<HTMLElement | null> },
) {
  const [opening, setOpening] = useState<{
    account: WorkspaceConnection;
    id: string;
    route: string;
    origin: HTMLButtonElement | null;
    mentionText?: string;
  }>();
  const inScope =
    scope !== null &&
    !scope.account.lifetime.aborted &&
    opening?.account === scope.account &&
    opening.route === scope.route &&
    opening.mentionText === mentionSource?.text;
  // Only the already opened mention needs a focus destination after denial.
  const sourceDenied =
    inScope &&
    mentionSource !== undefined &&
    authorsFor(opening.account).select([opening.id])().get(opening.id) === null;
  const active =
    inScope && (sourceDenied || (opening.id === id && opening.origin !== null))
      ? opening
      : undefined;
  useLayoutEffect(() => {
    if (opening && !active) setOpening(undefined);
  }, [opening, active]);
  return {
    sourceDenied,
    open:
      scope && id && !sourceDenied
        ? (element: HTMLButtonElement) => {
            if (!scope.account.lifetime.aborted)
              setOpening({
                account: scope.account,
                id,
                origin: element,
                route: scope.route,
                mentionText: mentionSource?.text,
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
          mentionSource={mentionSource?.element}
          onClose={() =>
            setOpening(sourceDenied ? { ...active, origin: null } : undefined)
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
  const header = dialog.querySelector<HTMLElement>("header");
  const height = (body?.scrollHeight ?? 0) + (header?.offsetHeight ?? 0) + 2;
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
  mentionSource,
  onClose,
}: {
  origin: HTMLButtonElement;
  id: string;
  scope: ProfileTriggerScope;
  locale: EntryLanguage;
  mentionSource?: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  const pressedBackdrop = useRef(false);
  const register = scope.dialog;
  const anchor = Boolean(mentionSource) && !isMobile;
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    register(element);
    closeButton.current?.focus({ preventScroll: true });
    const viewport = window.visualViewport;
    const currentSource = () =>
      origin.isConnected ? origin : mentionSource?.current;
    const measure = () => {
      const source = currentSource();
      if (source) placeCard(element, source);
    };
    const size =
      anchor && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : undefined;
    if (anchor) {
      measure();
      size?.observe(element);
      window.addEventListener("resize", measure);
      viewport?.addEventListener("resize", measure);
      viewport?.addEventListener("scroll", measure);
    }
    return () => {
      size?.disconnect();
      if (anchor) {
        window.removeEventListener("resize", measure);
        viewport?.removeEventListener("resize", measure);
        viewport?.removeEventListener("scroll", measure);
      }
      element.close();
      register(null);
      if (restore.current) currentSource()?.focus({ preventScroll: true });
    };
  }, [origin, register, anchor, mentionSource]);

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
      <header className="window-dialog__heading">
        <h2>{text.profile}</h2>
        <button
          type="button"
          ref={closeButton}
          className="directory-join-close"
          aria-label={text.close}
          onClick={dismiss}
        >
          <span aria-hidden="true">×</span>
        </button>
      </header>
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
