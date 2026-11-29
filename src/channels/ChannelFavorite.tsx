import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import { channelFavoriteCopy } from "./channel-favorite-copy.ts";
import { channelKindIconPaths } from "./channel-kind-icon-paths.ts";
import type { FavoriteControl } from "./use-channel-favorites.ts";
import "./channel-favorite.css";

function FavoriteMark() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 17.75 5.82 21l1.18-6.88-5-4.87 6.91-1L12 2l3.09 6.25 6.91 1-5 4.87L18.18 21z" />
    </svg>
  );
}

export function ChannelFavoriteStar({ action }: { action: FavoriteControl }) {
  return (
    <button
      type="button"
      className="channels-icon-action channel-favorite-star"
      aria-label={action.title}
      title={action.title}
      aria-pressed={action.pressed}
      aria-disabled={action.disabled}
      aria-busy={action.busy}
      data-filled={action.filled || undefined}
      onClick={action.activate}
    >
      <FavoriteMark />
    </button>
  );
}

export function ChannelFavoriteItem({
  action,
  use,
  tile = false,
}: {
  action: FavoriteControl;
  use: () => void;
  tile?: boolean;
}) {
  return (
    <button
      type="button"
      className={tile ? "channel-favorite-tile" : "collection-channel-action"}
      data-favorite-action
      aria-pressed={tile ? action.pressed : undefined}
      aria-disabled={action.disabled}
      aria-busy={action.busy}
      onClick={() => {
        if (!action.disabled) use();
      }}
    >
      <FavoriteMark />
      <span>
        {action.label}
        {action.detail && <small>{action.detail}</small>}
      </span>
    </button>
  );
}

export function FavoriteMenuStatus({
  action,
  open,
}: {
  action: FavoriteControl | undefined;
  open: boolean;
}) {
  const waiting = action?.waiting === true;
  const label = action?.detail ?? action?.label;
  const wasWaiting = useRef(false);
  const [announcement, setAnnouncement] = useState<string>();
  useEffect(() => {
    if (!open || waiting) setAnnouncement(undefined);
    else if (wasWaiting.current) setAnnouncement(label);
    wasWaiting.current = open && waiting;
  }, [open, waiting, label]);
  return (
    <span className="workspace-presence-announcement" role="status">
      {announcement}
    </span>
  );
}

export function SidebarFavoriteTrigger({
  channelId,
  title,
  kind,
  language,
  expanded,
  menuId,
  show,
}: {
  channelId: string;
  title: string;
  kind: string;
  language: EntryLanguage;
  expanded: boolean;
  menuId: string;
  show: (anchor: HTMLButtonElement) => void;
}) {
  const t = channelFavoriteCopy[language];
  const label =
    kind === "D" || kind === "G" ? t.chatMenu(title) : t.menu(title);
  return (
    <button
      type="button"
      className="sidebar-favorite-trigger"
      data-sidebar-favorite={channelId}
      aria-label={label}
      title={label}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      aria-controls={expanded ? menuId : undefined}
      onClick={(event) => show(event.currentTarget)}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 16 16"
        aria-hidden="true"
        fill="currentColor"
      >
        <circle cx="8" cy="3" r="1.2" />
        <circle cx="8" cy="8" r="1.2" />
        <circle cx="8" cy="13" r="1.2" />
      </svg>
    </button>
  );
}

export function SidebarFavoriteMenu({
  id,
  title,
  kind,
  language,
  action,
  anchor,
  dismiss,
}: {
  id: string;
  title: string;
  kind: string;
  language: EntryLanguage;
  action: FavoriteControl;
  anchor: () => HTMLButtonElement | null;
  dismiss: () => void;
}) {
  const t = channelFavoriteCopy[language];
  const dialog = useRef<HTMLDialogElement>(null);
  function close() {
    dialog.current?.close();
    dismiss();
    anchor()?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    const box = dialog.current;
    if (!box) return;
    box.showModal();
    box
      .querySelector<HTMLButtonElement>("[data-favorite-action]")
      ?.focus({ preventScroll: true });
    return () => box.close();
  }, []);
  useLayoutEffect(() => {
    const box = dialog.current;
    if (!box) return;
    const position = () => {
      const rect = anchor()?.getBoundingClientRect();
      if (!rect) return;
      const { width, height } = box.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom;
      const top =
        below >= height + 8 || below >= rect.top
          ? rect.bottom + 4
          : rect.top - height - 4;
      box.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
      box.style.top = `${Math.max(8, Math.min(top, window.innerHeight - height - 8))}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(box);
    window.addEventListener("resize", position);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
    };
  }, [anchor]);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: The backdrop checks a pointer tap. Escape and close use their own handlers.
    <dialog
      ref={dialog}
      id={id}
      aria-label={title}
      className="collection-channel-popover sidebar-favorite-menu"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget || event.detail === 0) return;
        const { left, top, right, bottom } =
          event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < left ||
          event.clientX > right ||
          event.clientY < top ||
          event.clientY > bottom
        )
          close();
      }}
    >
      <header>
        <svg
          className="collection-sheet-mark"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path
            d={
              kind === "G"
                ? channelKindIconPaths.group
                : kind === "P"
                  ? channelKindIconPaths.lock
                  : kind === "D"
                    ? "M3 6h18v12H7l-4 3z"
                    : channelKindIconPaths.hash
            }
          />
        </svg>
        <h2>{title}</h2>
        <button
          type="button"
          className="channels-icon-action"
          aria-label={t.close}
          onClick={close}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
          >
            <path d="m6 6 12 12M6 18 18 6" />
          </svg>
        </button>
      </header>
      <div className="collection-channel-actions">
        <ChannelFavoriteItem
          action={action}
          use={() => {
            close();
            action.activate();
          }}
        />
      </div>
      <FavoriteMenuStatus action={action} open />
    </dialog>
  );
}
