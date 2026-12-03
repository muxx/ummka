import { useEffect, useRef, useState } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import { channelFavoriteCopy } from "./channel-favorite-copy.ts";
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
      data-tooltip={action.title}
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
      data-sidebar-menu-option="favorite"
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
      data-tooltip={label}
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
