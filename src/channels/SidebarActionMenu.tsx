import { type ReactNode, type RefObject, useLayoutEffect, useRef } from "react";
import { isMobile } from "../build-platform.ts";
import { WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { channelKindIconPaths } from "./channel-kind-icon-paths.ts";
import { sidebarCategoryCopy } from "./sidebar-category-copy.ts";

const optionsSelector =
  ":is([data-sidebar-menu-option], [data-favorite-action]):not(:disabled)";

const paths = {
  ...channelKindIconPaths,
  bell: "M5 16h14l-2-4V9a5 5 0 0 0-10 0v3Zm5 3a2 2 0 0 0 4 0",
  edit: "m4 16 11-11 4 4L8 20H4Zm9-9 4 4",
  link: "m10 13 4-4m-2-2 2-2a4 4 0 0 1 6 6l-3 3m-2 1-3 3a4 4 0 0 1-6-6l3-3",
  alpha: "M3 16 6 6l3 10m-5-3h4m4-7h6l-6 10h6",
  recent: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4v5l3 2",
  manual: "M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1",
  compass: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm4 5-2 6-6 2 2-6Z",
  plus: "M12 4v16M4 12h16",
  teams: "M3 21V10l5-4 5 4v11H3Zm8-13V3h10v18h-8m3-14h2m-2 4h2m-2 4h2",
  folder: "M3 19h18V7h-9l-2-2H3z",
  create: "M3 19h18V7h-9l-2-2H3zM12 10v6m-3-3h6",
  move: "M4 12h15m-6-6 6 6-6 6",
  back: "M19 12H5m7-7-7 7 7 7",
  close: "m6 6 12 12M18 6 6 18",
  logout: "M10 4H4v16h6m4-4 4-4-4-4m4 4H8",
  trash: "M3 6h18M8 6V3h8v3m3 0-1 15H6L5 6m5 4v7m4-7v7",
  chat: "M3 6h18v12H7l-4 3z",
  check: "m5 12 4 4L19 6",
  star: "M12 17.75 5.82 21l1.18-6.88-5-4.87 6.91-1L12 2l3.09 6.25 6.91 1-5 4.87L18.18 21z",
};

export function SidebarActionIcon({
  name,
  className,
}: {
  name: keyof typeof paths;
  className?: string;
}) {
  return (
    <svg
      className={className}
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
      <path d={paths[name]} />
    </svg>
  );
}

export function SidebarActionMenu({
  id,
  title,
  subtitle,
  icon,
  mark,
  busy,
  compact,
  language,
  anchor,
  focus,
  dialogRef,
  dismiss,
  back,
  children,
}: {
  id: string;
  title: string;
  subtitle?: string;
  icon: keyof typeof paths;
  mark?: ReactNode;
  busy?: boolean;
  compact: boolean;
  language: EntryLanguage;
  anchor: () => HTMLButtonElement | null;
  focus?: string;
  dialogRef?: RefObject<HTMLDialogElement | null>;
  dismiss: () => void;
  back?: () => void;
  children: ReactNode;
}) {
  const localDialog = useRef<HTMLDialogElement>(null);
  const dialog = dialogRef ?? localDialog;
  const lastFocused = useRef<HTMLElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  function close() {
    if (busy) return;
    dialog.current?.close();
    dismiss();
    anchor()?.focus({ preventScroll: true });
  }
  function cancel() {
    if (busy) return;
    if (back) back();
    else close();
  }

  useLayoutEffect(() => {
    const box = dialog.current;
    if (!box) return;
    box.showModal();
    const target = focus
      ? box.querySelector<HTMLButtonElement>(
          `[data-sidebar-menu-option="${focus}"]`,
        )
      : null;
    (target ?? box.querySelector<HTMLButtonElement>(optionsSelector))?.focus({
      preventScroll: true,
    });
    return () => box.close();
  }, [dialog, focus]);
  useLayoutEffect(() => {
    const box = dialog.current;
    if (!box) return;
    const position = () => {
      // Rotation changes the long edge of a phone, not its action surface.
      const phoneLandscape =
        window.innerHeight <= 740 && window.innerWidth > window.innerHeight;
      if (isMobile && (compact || phoneLandscape)) {
        box.style.removeProperty("left");
        box.style.removeProperty("top");
        return;
      }
      const element = anchor();
      const rect = element?.getBoundingClientRect();
      if (!rect) return;
      const { width, height } = box.getBoundingClientRect();
      const viewport = window.visualViewport;
      const availableWidth = viewport?.width ?? window.innerWidth;
      const availableHeight = viewport?.height ?? window.innerHeight;
      const below = availableHeight - rect.bottom;
      const top =
        below >= height + 8 || below >= rect.top
          ? rect.bottom + 4
          : rect.top - height - 4;
      const left = element?.classList.contains("workspace-category__menu")
        ? rect.right - width
        : rect.left;
      box.style.left = `${Math.max(8, Math.min(left, availableWidth - width - 8))}px`;
      box.style.top = `${Math.max(8, Math.min(top, availableHeight - height - 8))}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(box);
    window.addEventListener("resize", position);
    window.visualViewport?.addEventListener("resize", position);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("resize", position);
    };
  }, [anchor, dialog, compact]);
  useLayoutEffect(() => {
    const box = dialog.current;
    const previous = lastFocused.current;
    if (
      box?.open &&
      previous &&
      !box.contains(previous) &&
      (document.activeElement === document.body ||
        document.activeElement === box)
    )
      (backButton.current ?? closeButton.current)?.focus({
        preventScroll: true,
      });
  });
  return (
    <WindowDialog
      presentation="actions"
      ref={dialog}
      id={id}
      aria-label={title}
      aria-busy={busy || undefined}
      onFocusCapture={(event) => {
        if (
          event.target instanceof HTMLElement &&
          event.target !== dialog.current
        )
          lastFocused.current = event.target;
      }}
      className="collection-channel-popover sidebar-favorite-menu sidebar-action-menu"
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
      onKeyDown={(event) => {
        if (event.target instanceof HTMLInputElement || busy) return;
        if (event.key === "ArrowLeft" && back) {
          event.preventDefault();
          back();
          return;
        }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
          return;
        const options = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>(
            optionsSelector,
          ),
        );
        const at = options.indexOf(document.activeElement as HTMLButtonElement);
        const step = event.key === "ArrowDown" ? 1 : -1;
        const next =
          event.key === "Home" || (at < 0 && step > 0)
            ? 0
            : event.key === "End" || at < 0
              ? options.length - 1
              : (options.length + at + step) % options.length;
        options[next]?.focus();
        event.preventDefault();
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
        {back ? (
          <button
            type="button"
            className="channels-icon-action"
            aria-label={sidebarCategoryCopy[language].back}
            disabled={busy}
            ref={backButton}
            onClick={back}
          >
            <SidebarActionIcon name="back" />
          </button>
        ) : (
          (mark ?? (
            <SidebarActionIcon
              name={icon}
              className={
                icon === "folder" ? "collection-sheet-mark" : undefined
              }
            />
          ))
        )}
        <div className="sidebar-action-menu__heading">
          <h2>{title}</h2>
          {subtitle && <small>{subtitle}</small>}
        </div>
        <button
          type="button"
          className="channels-icon-action"
          aria-label={sidebarCategoryCopy[language].close}
          disabled={busy}
          ref={closeButton}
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
      <fieldset
        className="collection-channel-actions"
        disabled={busy}
        inert={busy || undefined}
      >
        {children}
      </fieldset>
    </WindowDialog>
  );
}

export function SidebarMenuItem({
  icon,
  label,
  detail,
  current,
  tile,
  option,
  onClick,
  disabled,
  destructive,
}: {
  icon: keyof typeof paths;
  label: string;
  detail?: string;
  current?: boolean;
  tile?: boolean;
  option?: string;
  onClick: (keyboard: boolean) => void;
  disabled?: boolean;
  destructive?: boolean;
}) {
  return (
    <button
      type="button"
      className={tile ? "channel-favorite-tile" : "collection-channel-action"}
      data-destructive={destructive || undefined}
      data-sidebar-menu-option={option ?? ""}
      aria-current={current || undefined}
      disabled={disabled}
      onClick={(event) => onClick(event.detail === 0)}
    >
      <SidebarActionIcon name={icon} />
      <span>
        {label}
        {detail && (
          <small className="sidebar-action-menu__detail">{detail}</small>
        )}
      </span>
      {current && (
        <span className="sidebar-action-menu__current">
          <SidebarActionIcon name="check" />
        </span>
      )}
    </button>
  );
}
