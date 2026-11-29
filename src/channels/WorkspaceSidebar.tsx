import {
  type KeyboardEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { usesMacOSOverlay } from "../build-platform.ts";
import type { EntryLanguage } from "../entry/language.ts";
import type { visibleSidebar } from "../mattermost/sidebar-rows.ts";
import {
  ChannelFavoriteItem,
  FavoriteMenuStatus,
  SidebarFavoriteTrigger,
} from "./ChannelFavorite.tsx";
import { CloseConversationItem } from "./CloseConversation.tsx";
import { SidebarActionIcon, SidebarActionMenu } from "./SidebarActionMenu.tsx";
import { SidebarCategoryEditor } from "./SidebarCategoryEditor.tsx";
import { SidebarConversationRow } from "./SidebarConversationRow.tsx";
import { StartConversationCategoryMenu } from "./StartConversationCategoryMenu.tsx";
import { sidebarCategoryCopy } from "./sidebar-category-copy.ts";
import type { useChannelFavorites } from "./use-channel-favorites.ts";
import type { CloseConversationControl } from "./use-close-conversations.ts";
import type { CustomSidebarCategories } from "./use-custom-sidebar-categories.ts";
import type { SidebarCategoryCatalog } from "./use-sidebar-category-catalog.ts";
import { workspaceCopy } from "./workspace-copy.ts";
import "./sidebar-custom-categories.css";

type Sections = ReturnType<typeof visibleSidebar>;
type Menu = {
  id: string;
  section: string;
  focus?: "create" | "delete" | "move" | "destination" | "check";
  opener: HTMLButtonElement;
} & ({ kind: "category" | "row" } | { kind: "move"; rooms: readonly string[] });
type MoveMenu = Extract<Menu, { kind: "move" }>;

export function WorkspaceSidebar({
  sections,
  choose,
  startConversation,
  currentRoomIn,
  favorite,
  closeConversation,
  categories,
  catalog,
  compact,
  language,
}: {
  sections: Sections;
  favorite: ReturnType<typeof useChannelFavorites>;
  closeConversation?: (
    id: string,
    kind: string,
    archived: boolean,
  ) => CloseConversationControl | undefined;
  categories: CustomSidebarCategories;
  catalog: SidebarCategoryCatalog;
  compact: boolean;
  choose: (id: string) => void;
  startConversation: (opener: HTMLButtonElement) => void;
  currentRoomIn: (categoryId: string) => string | undefined;
  language: EntryLanguage;
}) {
  const text = sidebarCategoryCopy[language];
  const prefix = useId();
  const root = useRef<HTMLElement>(null);
  const finishFocus = useRef<{
    category?: string;
    move?: MoveMenu;
    opener: HTMLButtonElement;
  }>(null);
  const waitingMoveMenu = useRef<MoveMenu | null>(null);
  const headingTargets = useRef(new Map<string, HTMLHeadingElement>());
  const [menu, setMenu] = useState<Menu | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [announcement, announce] = useState("");
  const lastPicked = useRef<string>(null);
  const shown = sections.filter(
    (section) =>
      section.rows.length ||
      section.kind === "channels" ||
      section.kind === "direct_messages" ||
      section.kind === "custom" ||
      section.kind === "managed",
  );
  const rows = shown.flatMap((section) => section.rows);
  const current = rows.find((row) => row.current);
  const section = shown.find((item) => item.id === menu?.section);
  const row =
    menu && menu.kind !== "category"
      ? rows.find((item) => item.id === menu.id && !item.archived)
      : undefined;
  const rowAction =
    !compact && row && favorite.action(row.id, row.kind, row.archived);
  const closeAction =
    !compact && row && closeConversation?.(row.id, row.kind, row.archived);
  const targetIds =
    menu?.kind === "move"
      ? menu.rooms
      : row && picked.includes(row.id)
        ? rows.filter((item) => picked.includes(item.id)).map(({ id }) => id)
        : row
          ? [row.id]
          : [];
  const movement = targetIds.length ? catalog.movement(targetIds) : "allowed";
  const destinations =
    menu?.kind === "move" && row
      ? categories.destinations(row.id, targetIds)
      : [];
  const movePending = categories.movePhase !== undefined;
  const unavailableTargets = menu?.kind === "move" && !destinations.length;
  const movementIssue = unavailableTargets
    ? text.unavailable
    : movement === "managed"
      ? text.managed
      : movement === "loading"
        ? text.readRights
        : movement === "allowed"
          ? undefined
          : text.noRights;
  const selectedCount =
    targetIds.length > 1 ? text.selected(targetIds.length) : undefined;

  function anchor() {
    if (!menu) return null;
    if (menu.opener.isConnected) return menu.opener;
    return (
      root.current?.querySelector<HTMLButtonElement>(
        `[data-sidebar-favorite="${CSS.escape(menu.id)}"]`,
      ) ?? null
    );
  }
  const closeMove = useCallback((move: MoveMenu) => {
    finishFocus.current = { move, opener: move.opener };
    setMenu(null);
  }, []);
  useLayoutEffect(() => {
    if (menu?.kind === "move" && !categories.editor) {
      if (
        !row ||
        compact ||
        (!movePending && waitingMoveMenu.current === menu)
      ) {
        waitingMoveMenu.current = null;
        closeMove(menu);
        return;
      }
      waitingMoveMenu.current = movePending ? menu : null;
    } else {
      waitingMoveMenu.current = null;
      if (menu && (!section || (menu.kind === "row" && (!row || compact))))
        setMenu(null);
    }
  }, [menu, section, row, compact, movePending, categories.editor, closeMove]);
  useLayoutEffect(() => {
    const pending = finishFocus.current;
    if (!pending || menu || categories.editor) return;
    finishFocus.current = null;
    const heading =
      pending.category && headingTargets.current.get(pending.category);
    if (heading) heading.focus();
    else if (pending.opener.isConnected)
      pending.opener.focus({ preventScroll: true });
    else if (pending.move) {
      const { id, section: source } = pending.move;
      const opener = root.current?.querySelector<HTMLButtonElement>(
        `[data-sidebar-favorite="${CSS.escape(id)}"]`,
      );
      const rowSection = shown.find((item) =>
        item.rows.some((row) => row.id === id),
      );
      const target = rowSection && headingTargets.current.get(rowSection.id);
      (
        opener ??
        target ??
        headingTargets.current.get(source) ??
        headingTargets.current.values().next().value
      )?.focus({ preventScroll: true });
    }
  });
  useLayoutEffect(() => {
    if (!compact || !picked.length) return;
    setPicked([]);
    lastPicked.current = null;
  }, [compact, picked]);
  useEffect(() => {
    if (!picked.length || compact) return;
    function clear() {
      setPicked([]);
      lastPicked.current = null;
      announce(text.selectionCleared);
    }
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        clear();
    }
    function clearOnEscape(event: globalThis.KeyboardEvent) {
      if (
        event.key === "Escape" &&
        !menu &&
        !categories.editor &&
        !event.defaultPrevented
      ) {
        event.preventDefault();
        clear();
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", clearOnEscape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", clearOnEscape);
    };
  }, [picked, compact, menu, categories.editor, text.selectionCleared]);

  function modified(event: MouseEvent | KeyboardEvent, id: string) {
    const toggle = usesMacOSOverlay ? event.metaKey : event.ctrlKey;
    if (compact || (!toggle && !event.shiftKey)) return false;
    event.preventDefault();
    const initial = picked.length ? picked : current ? [current.id] : [];
    let next: string[];
    if (toggle) {
      next = initial.includes(id)
        ? initial.filter((item) => item !== id)
        : [...initial, id];
      lastPicked.current = id;
    } else {
      const first = rows.findIndex(
        (row) => row.id === (lastPicked.current ?? current?.id),
      );
      const last = rows.findIndex((row) => row.id === id);
      if (first < 0 || last < 0 || first === last) return true;
      next = rows
        .slice(Math.min(first, last), Math.max(first, last) + 1)
        .map((row) => row.id);
    }
    setPicked(next);
    announce(
      next.length
        ? `${text.selected(next.length)} — ${rows
            .filter((row) => next.includes(row.id))
            .map((row) => row.displayName)
            .join(", ")}.`
        : text.selectionCleared,
    );
    return true;
  }

  function openForm(kind: "create" | "delete") {
    if (!menu) return;
    const origin = menu.opener;
    setMenu({ ...menu, focus: kind });
    const finish = (category?: string) => {
      finishFocus.current = { category, opener: origin };
      setMenu(null);
    };
    if (kind === "create") {
      categories.open({
        kind,
        rooms:
          menu.kind === "move"
            ? rows
                .filter((room) => targetIds.includes(room.id))
                .map((room) => ({ id: room.id, name: room.displayName }))
            : [],
        finish,
        moved: (ids) =>
          setPicked((before) => before.filter((id) => !ids.includes(id))),
      });
    } else if (section?.kind === "custom") {
      const index = shown.indexOf(section);
      categories.open({
        kind,
        id: section.id,
        name: section.title,
        openRoom: currentRoomIn(section.id),
        neighbour: (shown[index + 1] ?? shown[index - 1])?.id,
        finish,
      });
    }
  }

  return (
    <section
      ref={root}
      className="workspace-categories"
      aria-label={workspaceCopy[language].sidebar}
    >
      {shown.map((section) => {
        const headingId = `${prefix}-${section.id}`;
        const categoryActions =
          section.kind === "channels" ||
          section.kind === "favorites" ||
          section.kind === "custom";
        return (
          <section key={section.id} aria-labelledby={headingId}>
            <div
              data-sidebar-category-id={section.id}
              className={
                section.kind === "direct_messages"
                  ? "direct-message-category"
                  : "workspace-category__heading"
              }
            >
              <h2
                id={headingId}
                tabIndex={-1}
                title={section.title}
                ref={(node) => {
                  if (node) headingTargets.current.set(section.id, node);
                  else headingTargets.current.delete(section.id);
                }}
              >
                {section.title}
              </h2>
              {section.kind === "direct_messages" && (
                <StartConversationCategoryMenu
                  language={language}
                  start={startConversation}
                />
              )}
              {categoryActions && (
                <button
                  type="button"
                  className="workspace-category__menu channels-icon-action"
                  aria-label={text.menu(section.title)}
                  aria-haspopup="dialog"
                  aria-expanded={
                    menu?.kind === "category" &&
                    menu.section === section.id &&
                    !categories.editor
                  }
                  onClick={(event) =>
                    setMenu({
                      id: section.id,
                      section: section.id,
                      kind: "category",
                      opener: event.currentTarget,
                    })
                  }
                >
                  <svg
                    aria-hidden="true"
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    fill="currentColor"
                  >
                    <circle cx="3" cy="8" r="1.25" />
                    <circle cx="8" cy="8" r="1.25" />
                    <circle cx="13" cy="8" r="1.25" />
                  </svg>
                </button>
              )}
            </div>
            <ul>
              {section.rows.map((item) => {
                const action =
                  !compact &&
                  favorite.action(item.id, item.kind, item.archived);
                const hasActions =
                  action ||
                  (!compact &&
                    closeConversation?.(item.id, item.kind, item.archived));
                return (
                  <li
                    key={item.id}
                    className={
                      hasActions ? "sidebar-conversation-actions" : undefined
                    }
                  >
                    <SidebarConversationRow
                      row={item}
                      language={language}
                      picked={!compact && picked.includes(item.id)}
                      choose={(id, event) => {
                        if (!modified(event, id)) {
                          setPicked([]);
                          lastPicked.current = null;
                          choose(id);
                        }
                      }}
                      pick={(event) => {
                        if (event.key === "Enter") modified(event, item.id);
                      }}
                    />
                    {hasActions && (
                      <SidebarFavoriteTrigger
                        channelId={item.id}
                        title={item.title}
                        kind={item.kind}
                        language={language}
                        expanded={
                          menu?.id === item.id &&
                          (menu.section === section.id ||
                            !menu.opener.isConnected)
                        }
                        menuId={`${prefix}-menu`}
                        show={(opener) => {
                          setMenu({
                            id: item.id,
                            section: section.id,
                            kind: "row",
                            opener,
                          });
                          if (action) favorite.openMenu();
                        }}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      <span className="workspace-presence-announcement" role="status">
        {announcement}
      </span>
      {categories.editor ? (
        <SidebarCategoryEditor
          editor={categories.editor}
          language={language}
          submit={categories.submit}
          dismiss={categories.dismiss}
        />
      ) : menu && (menu.kind === "category" ? section : row && rowAction) ? (
        <SidebarActionMenu
          key={menu.kind}
          id={`${prefix}-menu`}
          title={
            menu.kind === "move"
              ? text.move
              : (row?.displayName ?? section?.title ?? "")
          }
          subtitle={
            menu.kind === "move"
              ? (selectedCount ?? row?.displayName)
              : selectedCount
          }
          icon={
            menu.kind === "category"
              ? "folder"
              : menu.kind === "move"
                ? "move"
                : row?.kind === "G"
                  ? "group"
                  : row?.kind === "P"
                    ? "lock"
                    : row?.kind === "D"
                      ? "chat"
                      : "hash"
          }
          compact={compact}
          anchor={anchor}
          focus={menu.focus}
          dismiss={() => setMenu(null)}
          back={
            menu.kind === "move"
              ? () => setMenu({ ...menu, kind: "row", focus: "move" })
              : undefined
          }
          language={language}
        >
          {menu.kind === "row" && rowAction ? (
            <>
              <ChannelFavoriteItem
                action={rowAction}
                use={() => {
                  setMenu(null);
                  anchor()?.focus({ preventScroll: true });
                  rowAction.activate();
                }}
              />
              <button
                type="button"
                className="collection-channel-action"
                data-sidebar-menu-option="move"
                aria-disabled={Boolean(movementIssue) || undefined}
                onClick={() => {
                  if (!movementIssue)
                    setMenu({
                      ...menu,
                      kind: "move",
                      rooms: targetIds,
                      focus:
                        categories.movePhase === "unknown"
                          ? "check"
                          : "destination",
                    });
                }}
              >
                <SidebarActionIcon name="move" />
                <span>
                  {text.move}
                  {movementIssue && <small>{movementIssue}</small>}
                </span>
              </button>
              {closeAction && (
                <CloseConversationItem
                  action={closeAction}
                  use={() => {
                    setMenu(null);
                    anchor()?.focus({ preventScroll: true });
                    closeAction.activate();
                  }}
                />
              )}
              <FavoriteMenuStatus action={rowAction} open />
            </>
          ) : (
            <>
              {menu.kind === "category" && section?.kind === "custom" && (
                <button
                  type="button"
                  className="collection-channel-action"
                  data-sidebar-menu-option="delete"
                  data-destructive
                  onClick={() => openForm("delete")}
                >
                  <SidebarActionIcon name="trash" />
                  {text.remove}
                </button>
              )}
              {menu.kind === "move" && row && (
                <>
                  {destinations.map((destination) => (
                    <button
                      key={destination.id}
                      type="button"
                      className="collection-channel-action"
                      data-sidebar-menu-option="destination"
                      aria-current={destination.current || undefined}
                      aria-disabled={
                        Boolean(movementIssue) || movePending || undefined
                      }
                      onClick={() => {
                        if (movementIssue || movePending) return;
                        if (
                          categories.moveTo(
                            row.id,
                            destination.id,
                            targetIds,
                            (ids) =>
                              setPicked((before) =>
                                before.filter((id) => !ids.includes(id)),
                              ),
                          )
                        )
                          closeMove(menu);
                      }}
                    >
                      <SidebarActionIcon
                        name={destination.favorite ? "star" : "folder"}
                      />
                      {destination.title}
                      {destination.current && (
                        <span className="sidebar-action-menu__current">
                          <SidebarActionIcon name="check" />
                        </span>
                      )}
                    </button>
                  ))}
                  {movePending && (
                    <button
                      type="button"
                      className="collection-channel-action"
                      data-sidebar-menu-option="check"
                      aria-disabled={
                        categories.movePhase !== "unknown" || undefined
                      }
                      onClick={categories.checkMove}
                    >
                      {categories.movePhase === "unknown"
                        ? text.check
                        : categories.movePhase === "checking"
                          ? text.checking
                          : text.moving}
                    </button>
                  )}
                </>
              )}
              <button
                type="button"
                className="collection-channel-action"
                data-sidebar-menu-option="create"
                aria-disabled={
                  (menu.kind === "move" && Boolean(movementIssue)) || undefined
                }
                onClick={() => {
                  if (menu.kind !== "move" || !movementIssue)
                    openForm("create");
                }}
              >
                <SidebarActionIcon name="create" />
                <span>
                  {text.create}
                  {unavailableTargets && <small>{text.unavailable}</small>}
                </span>
              </button>
            </>
          )}
        </SidebarActionMenu>
      ) : null}
    </section>
  );
}
