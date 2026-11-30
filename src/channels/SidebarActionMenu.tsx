import { type ReactNode, useLayoutEffect, useRef } from "react";
import { isMobile } from "../build-platform.ts";
import { WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { channelKindIconPaths } from "./channel-kind-icon-paths.ts";
import { sidebarCategoryCopy } from "./sidebar-category-copy.ts";

const paths = {
  ...channelKindIconPaths,
  folder: "M3 19h18V7h-9l-2-2H3z",
  create: "M3 19h18V7h-9l-2-2H3zM12 10v6m-3-3h6",
  move: "M4 12h15m-6-6 6 6-6 6",
  back: "M19 12H5m7-7-7 7 7 7",
  logout: "M10 4H4v16h6m4-4 4-4-4-4m4 4H8",
  trash: "M3 6h18M8 6V3h8v3m3 0-1 15H6L5 6m5 4v7m4-7v7",
  chat: "M3 6h18v12H7l-4 3z",
  check: "m5 12 4 4L19 6",
  star: "M12 17.75 5.82 21l1.18-6.88-5-4.87 6.91-1L12 2l3.09 6.25 6.91 1-5 4.87L18.18 21z",
};

export function SidebarActionIcon({ name }: { name: keyof typeof paths }) {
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
      <path d={paths[name]} />
    </svg>
  );
}

export function SidebarActionMenu({
  id,
  title,
  subtitle,
  icon,
  compact,
  language,
  anchor,
  focus,
  dismiss,
  back,
  children,
}: {
  id: string;
  title: string;
  subtitle?: string;
  icon: keyof typeof paths;
  compact: boolean;
  language: EntryLanguage;
  anchor: () => HTMLButtonElement | null;
  focus?: "create" | "delete" | "move" | "destination" | "check";
  dismiss: () => void;
  back?: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const lastFocused = useRef<HTMLElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const mobileSheet = compact && isMobile;
  function close() {
    dialog.current?.close();
    dismiss();
    anchor()?.focus({ preventScroll: true });
  }
  function cancel() {
    if (back) back();
    else close();
  }

  useLayoutEffect(() => {
    const box = dialog.current;
    if (!box) return;
    box.showModal();
    const options = "[data-sidebar-menu-option], [data-favorite-action]";
    const target = focus
      ? box.querySelector<HTMLButtonElement>(
          `[data-sidebar-menu-option="${focus}"]`,
        )
      : null;
    (target ?? box.querySelector<HTMLButtonElement>(options))?.focus({
      preventScroll: true,
    });
    return () => box.close();
  }, [focus]);
  useLayoutEffect(() => {
    const box = dialog.current;
    if (!box) return;
    const position = () => {
      if (mobileSheet) {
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
  }, [anchor, mobileSheet]);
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
        if (event.key === "ArrowLeft" && back) {
          event.preventDefault();
          back();
          return;
        }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
          return;
        const options = Array.from(
          event.currentTarget.querySelectorAll<HTMLButtonElement>(
            "[data-sidebar-menu-option], [data-favorite-action]",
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
            ref={backButton}
            onClick={back}
          >
            <SidebarActionIcon name="back" />
          </button>
        ) : (
          <SidebarActionIcon name={icon} />
        )}
        <div className="sidebar-action-menu__heading">
          <h2>{title}</h2>
          {subtitle && <small>{subtitle}</small>}
        </div>
        <button
          type="button"
          className="channels-icon-action"
          aria-label={sidebarCategoryCopy[language].close}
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
      <div className="collection-channel-actions">{children}</div>
    </WindowDialog>
  );
}
