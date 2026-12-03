import {
  type ReactNode,
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import { WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { archiveTeamChannelCopy } from "./archive-team-channel-copy.ts";
import { BookmarkIcon } from "./BookmarkIcon.tsx";
import { bookmarkCopy } from "./ChannelBookmarksPanel.tsx";
import {
  ChannelFavoriteItem,
  ChannelFavoriteStar,
  FavoriteMenuStatus,
} from "./ChannelFavorite.tsx";
import { useChannelFieldLabel } from "./ChannelFieldText.tsx";
import { FileIcon, filePanelCopy } from "./ChannelFilesPanel.tsx";
import { channelInformationTitle } from "./ChannelInformationPanel.tsx";
import { CloseConversationItem } from "./CloseConversation.tsx";
import { channelKindIconPaths } from "./channel-kind-icon-paths.ts";
import { notificationCopy } from "./channel-notification-copy.ts";
import { collectionCopy } from "./collection-copy.ts";
import { editTeamChannelCopy } from "./edit-team-channel-copy.ts";
import { PublishedCompactText } from "./PublishedCompactText.tsx";
import type { CompactPostText } from "./published-post-excerpt.ts";
import { startConversationCopy } from "./start-conversation-copy.ts";
import type { FavoriteControl } from "./use-channel-favorites.ts";
import type { CloseConversationControl } from "./use-close-conversations.ts";
import "./conversation-heading.css";

// These Tabler icons are shared with the interactive channel menu prototype.
const sheetIconPaths = {
  ...channelKindIconPaths,
  bell: "M10 5a2 2 0 1 1 4 0a7 7 0 0 1 4 6v3a4 4 0 0 0 2 3H4a4 4 0 0 0 2-3v-3a7 7 0 0 1 4-6 M9 17v1a3 3 0 0 0 6 0v-1",
  message:
    "M3 20l1.3-3.9c-2.324-3.437-1.426-7.872 2.1-10.374c3.526-2.501 8.59-2.296 11.845.48c3.255 2.777 3.695 7.266 1.029 10.501c-2.666 3.235-7.615 4.215-11.574 2.293L3 20",
  members:
    "M9 6a3 3 0 1 0 0 6a3 3 0 0 0 0-6M3 20v-1a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v1M17 6a3 3 0 0 1 0 6M21 20v-1a4 4 0 0 0-4-4",
  addPerson:
    "M8 7a4 4 0 1 0 8 0a4 4 0 0 0-8 0M4 21v-2a4 4 0 0 1 4-4h5M19 14v6m-3-3h6",
  info: "M12 7.5v.2M12 11v6M21 12a9 9 0 1 1-18 0a9 9 0 1 1 18 0",
  pencil: "M4 20h4L20 8l-4-4L4 16v4M14 6l4 4",
  pin: "M15 4.5l-4 4-4 1.5-1.5 1.5 7 7 1.5-1.5 1.5-4 4-4 M9 15l-4.5 4.5 M14.5 4l5.5 5.5",
} as const;

const channelKindIcons = { P: "lock", D: "message", G: "group" } as const;

function SheetIcon({
  name,
  className,
}: {
  name: keyof typeof sheetIconPaths;
  className?: string;
}) {
  return (
    <svg
      className={className}
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={sheetIconPaths[name]} />
    </svg>
  );
}

export type ChannelMenu = "title" | "quick" | null;

const channelMenuCopy = {
  en: {
    info: "Conversation info",
    details: "Info",
    members: "Members",
    actions: "Channel actions",
    chatActions: "Conversation actions",
  },
  ru: {
    info: "Сведения о беседе",
    details: "Сведения",
    members: "Участники",
    actions: "Действия с каналом",
    chatActions: "Действия с беседой",
  },
};

export function ChannelQuickActionsButton({
  kind,
  language,
  button,
  open,
  show,
}: {
  kind: string;
  language: EntryLanguage;
  button: RefObject<HTMLButtonElement | null>;
  open: boolean;
  show: () => void;
}) {
  const t = channelMenuCopy[language];
  const label = kind === "D" || kind === "G" ? t.chatActions : t.actions;
  return (
    <button
      ref={button}
      type="button"
      className="channels-icon-action pane-header-action channel-quick-actions"
      aria-label={label}
      data-tooltip={label}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={show}
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        aria-hidden="true"
        fill="currentColor"
      >
        <circle cx="5" cy="12" r="1.4" />
        <circle cx="12" cy="12" r="1.4" />
        <circle cx="19" cy="12" r="1.4" />
      </svg>
    </button>
  );
}

function ChannelTopicButton({
  id,
  topic,
  language,
  activate,
  openInfoId,
}: {
  id: string;
  topic: CompactPostText;
  language: EntryLanguage;
  activate: (opener: HTMLButtonElement) => void;
  openInfoId?: string;
}) {
  const { ref, label } = useChannelFieldLabel(topic);
  return (
    <span
      className="conversation-heading-description conversation-topic"
      id={id}
      data-tooltip={label}
      data-tooltip-overflow="bdi"
    >
      <button
        type="button"
        className="conversation-heading-topic"
        aria-label={`${channelInformationTitle(language)} · ${label}`}
        aria-expanded={Boolean(openInfoId)}
        aria-controls={openInfoId}
        onClick={(event) => activate(event.currentTarget)}
      />
      <bdi ref={ref}>
        <PublishedCompactText content={topic} interactive={language} />
      </bdi>
    </span>
  );
}

export function CollectionChannelMenu({
  headingId,
  headingRef,
  title,
  description,
  topic,
  openedTopic,
  kind,
  archived,
  language,
  compact,
  trigger,
  quickTrigger,
  renderQuick,
  open,
  setOpen,
  favorite,
  closeConversation,
  onCloseConversation,
  onInfo,
  onMembers,
  onRegroup,
  onPins,
  onFiles,
  onBookmarks,
  onNotifications,
  onEdit,
  onArchive,
  onRestore,
}: {
  headingId: string;
  headingRef: RefObject<HTMLHeadingElement | null>;
  title: string;
  description: string;
  topic?: CompactPostText;
  openedTopic?: { id: string; close: () => void };
  kind: string;
  archived: boolean;
  language: EntryLanguage;
  compact: boolean;
  trigger: RefObject<HTMLButtonElement | null>;
  renderQuick?: (
    content: (tiles?: ReactNode, rows?: ReactNode) => ReactNode,
  ) => ReactNode;
  quickTrigger: RefObject<HTMLButtonElement | null>;
  open: ChannelMenu;
  setOpen: (value: ChannelMenu) => void;
  favorite?: FavoriteControl;
  closeConversation?: CloseConversationControl;
  onCloseConversation?: (back: () => void) => void;
  onInfo?: (trigger: HTMLButtonElement) => void;
  onMembers?: (trigger: HTMLButtonElement) => void;
  onRegroup?: (trigger: HTMLButtonElement) => void;
  onPins: (trigger: HTMLButtonElement) => void;
  onFiles?: (trigger: HTMLButtonElement) => void;
  onBookmarks?: (trigger: HTMLButtonElement) => void;
  onNotifications?: () => void;
  onEdit?: (trigger: HTMLButtonElement) => void;
  onArchive?: (trigger: HTMLButtonElement) => void;
  onRestore?: (trigger: HTMLButtonElement) => void;
}) {
  const text = collectionCopy[language],
    id = useId();
  const mark = archived
    ? "archive"
    : kind === "P" || kind === "D" || kind === "G"
      ? channelKindIcons[kind]
      : "hash";
  const actionList = useRef<HTMLDivElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDialogElement>(null);
  const titleLabel = useRef<HTMLElement>(null);
  const selected = useRef("info");
  const quick = open === "quick";
  const showDialog = compact || quick;
  const menuTrigger = quick ? quickTrigger : trigger;
  const labels = channelMenuCopy[language];
  const actions = [
    { key: "info", icon: "info", label: labels.info, run: onInfo },
    { key: "members", icon: "members", label: labels.members, run: onMembers },
    {
      key: "regroup",
      icon: "addPerson",
      label: startConversationCopy[language].regroup.action,
      run: onRegroup,
    },
    { key: "pins", icon: "pin", label: text.pins, run: onPins },
    {
      key: "files",
      icon: <FileIcon />,
      label: filePanelCopy[language].title,
      run: onFiles,
    },
    {
      key: "bookmarks",
      icon: <BookmarkIcon />,
      label: bookmarkCopy[language].title,
      run: onBookmarks,
    },
    {
      key: "notifications",
      icon: "bell",
      label: notificationCopy[language].title,
      run: onNotifications,
    },
    {
      key: "edit",
      icon: "pencil",
      label: editTeamChannelCopy[language].edit,
      run: onEdit,
    },
    {
      key: "archive",
      icon: "archive",
      label: archiveTeamChannelCopy[language].archive.menu,
      run: onArchive,
    },
    {
      key: "restore",
      icon: "archive",
      label: archiveTeamChannelCopy[language].restore.menu,
      run: onRestore,
    },
  ] as const;
  useLayoutEffect(() => {
    if (showDialog || !open) return;
    const menu = popover.current;
    const anchor = titleLabel.current;
    if (!menu || !anchor) return;
    const position = () => {
      const rect = anchor.getBoundingClientRect();
      const { width, height } = menu.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom;
      const top =
        below >= height + 8 || below >= rect.top
          ? rect.bottom + 4
          : rect.top - height - 4;
      menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
      menu.style.top = `${Math.max(8, Math.min(top, window.innerHeight - height - 8))}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(anchor);
    observer.observe(menu);
    window.addEventListener("resize", position);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
    };
  }, [showDialog, open]);
  useLayoutEffect(() => {
    if (!open) return;
    const modal = showDialog ? sheet.current : null;
    modal?.showModal();
    const items = Array.from(
      actionList.current?.querySelectorAll<HTMLButtonElement>("button") ?? [],
    );
    const restored = quick && selected.current === "close-conversation";
    if (restored) selected.current = "info";
    const item = restored
      ? items.find(
          (entry) => entry.dataset.sidebarMenuOption === "close-conversation",
        )
      : quick
        ? !document.documentElement.hasAttribute("data-keyboard-navigation")
          ? (items.find((entry) => !entry.closest(".channel-favorite-shelf")) ??
            items[0])
          : items[0]
        : (items.find((entry) => entry.dataset.action === selected.current) ??
          items[0]);
    item?.focus({ preventScroll: true });
    return () => modal?.close();
  }, [showDialog, open, quick]);
  useLayoutEffect(() => {
    if (!open || showDialog) return;
    const opener = open === "title" ? headingRef : menuTrigger;
    function outside(event: Event) {
      if (
        event.target instanceof Node &&
        !opener.current?.contains(event.target) &&
        !popover.current?.contains(event.target)
      )
        setOpen(null);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [showDialog, headingRef, menuTrigger, open, setOpen]);
  function closeSheet() {
    actionList.current?.closest("dialog")?.close();
    setOpen(null);
  }
  function dismissMenu() {
    closeSheet();
    menuTrigger.current?.focus({ preventScroll: true });
  }
  const menu = open && (
    <div
      ref={actionList}
      id={id}
      role="menu"
      aria-label={text.menu}
      className={
        compact ? "collection-sheet-actions" : "collection-channel-actions"
      }
      onKeyDown={(event) => {
        const key = event.key;
        if (
          key !== "ArrowDown" &&
          key !== "ArrowUp" &&
          key !== "Home" &&
          key !== "End"
        )
          return;
        const items = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>("button"),
        );
        if (!items.length) return;
        event.preventDefault();
        const index = items.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        const next =
          key === "Home"
            ? 0
            : key === "End"
              ? items.length - 1
              : (index + (key === "ArrowDown" ? 1 : -1) + items.length) %
                items.length;
        items[next]?.focus();
      }}
    >
      {actions.map(
        ({ key, icon, label, run }) =>
          run && (
            <button
              type="button"
              key={key}
              role="menuitem"
              className="collection-channel-action"
              data-action={key}
              onFocus={() => {
                selected.current = key;
              }}
              onClick={() => {
                const opener = menuTrigger.current;
                if (!opener) return;
                selected.current = key;
                run(opener);
              }}
            >
              {typeof icon === "string" ? <SheetIcon name={icon} /> : icon}
              {label}
            </button>
          ),
      )}
    </div>
  );
  const quickActions = (tiles?: ReactNode, rows?: ReactNode) => (
    <div ref={actionList}>
      {(favorite || tiles) && (
        <div className="channel-favorite-shelf">
          {favorite && (
            <>
              <ChannelFavoriteItem
                tile
                action={favorite}
                use={() => {
                  closeSheet();
                  trigger.current?.focus({ preventScroll: true });
                  favorite.activate();
                }}
              />
              <FavoriteMenuStatus action={favorite} open={quick} />
            </>
          )}
          {tiles}
        </div>
      )}
      {(onInfo || closeConversation || rows) && (
        <div className="collection-sheet-actions">
          {onInfo && (
            <button
              type="button"
              className="collection-channel-action"
              data-sidebar-menu-option="info"
              onClick={() => {
                const opener = quickTrigger.current;
                if (opener) onInfo(opener);
              }}
            >
              <SheetIcon name="info" />
              {labels.details}
            </button>
          )}
          {rows}
          {closeConversation && (
            <CloseConversationItem
              action={closeConversation}
              use={() => {
                if (closeConversation.confirm) {
                  dismissMenu();
                  onCloseConversation?.(() => {
                    selected.current = "close-conversation";
                    setOpen("quick");
                  });
                } else {
                  dismissMenu();
                  closeConversation.activate();
                }
              }}
            />
          )}
        </div>
      )}
    </div>
  );
  const menuHeader = (
    <header>
      {!quick && <SheetIcon className="collection-sheet-mark" name={mark} />}
      <h2 id={`${id}-heading`}>{title}</h2>
      <button
        type="button"
        className="channels-icon-action"
        aria-label={text.closeMenu}
        onClick={dismissMenu}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
        >
          <path d="m6 6 12 12M6 18 18 6" />
        </svg>
      </button>
    </header>
  );
  const descriptionId = `${id}-description`;
  const canOpenTopic = !compact && topic && onInfo;
  const topicLine = canOpenTopic ? (
    <ChannelTopicButton
      id={descriptionId}
      topic={topic}
      language={language}
      activate={openedTopic?.close ?? onInfo}
      openInfoId={openedTopic?.id}
    />
  ) : (
    <span
      className="conversation-heading-description"
      id={descriptionId}
      data-tooltip={topic ? undefined : description}
      data-tooltip-overflow={topic ? undefined : ""}
    >
      <bdi>
        {topic ? (
          <PublishedCompactText content={topic} interactive={language} />
        ) : (
          description
        )}
      </bdi>
    </span>
  );
  return (
    <div className="collection-channel-menu">
      <h1
        id={headingId}
        ref={headingRef}
        tabIndex={-1}
        aria-label={title}
        data-compact-heading={compact || undefined}
      >
        <button
          type="button"
          ref={trigger}
          className="collection-channel-trigger"
          aria-label={`${text.menu}, ${title}`}
          aria-describedby={canOpenTopic ? undefined : descriptionId}
          aria-controls={
            open === "title" ? (compact ? `${id}-sheet` : id) : undefined
          }
          aria-expanded={open === "title"}
          aria-haspopup={compact ? "dialog" : "menu"}
          onClick={(event) => {
            selected.current = "info";
            if (compact || open === "title")
              event.currentTarget.focus({ preventScroll: true });
            setOpen(open === "title" ? null : "title");
          }}
        >
          <span className="conversation-heading-title">
            <SheetIcon className="conversation-heading-mark" name={mark} />
            <bdi ref={titleLabel}>{title}</bdi>
            <svg
              className="conversation-heading-chevron"
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </span>
        </button>
        {compact && topicLine}
        {!compact && favorite && <ChannelFavoriteStar action={favorite} />}
      </h1>
      {!compact && topicLine}
      {quick && renderQuick ? (
        renderQuick(quickActions)
      ) : open && showDialog ? (
        <WindowDialog
          presentation="actions"
          ref={sheet}
          id={`${id}-sheet`}
          className="collection-channel-sheet modal-layout"
          aria-labelledby={`${id}-heading`}
          onCancel={(event) => {
            event.preventDefault();
            dismissMenu();
          }}
          onClick={(event) => {
            if (event.target !== event.currentTarget || event.detail === 0)
              return;
            const { left, top, right, bottom } =
              event.currentTarget.getBoundingClientRect();
            if (
              event.clientX < left ||
              event.clientX > right ||
              event.clientY < top ||
              event.clientY > bottom
            )
              dismissMenu();
          }}
        >
          {menuHeader}
          {quick ? quickActions() : menu}
        </WindowDialog>
      ) : open ? (
        <div ref={popover} className="collection-channel-popover">
          {menuHeader}
          {menu}
        </div>
      ) : null}
    </div>
  );
}
