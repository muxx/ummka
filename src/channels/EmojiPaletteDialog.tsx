import {
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import { isMobile } from "../build-platform.ts";
import { prefersActionSheet, WindowDialog } from "../controls/WindowDialog.tsx";
import { preserveComposerSelection } from "./composer-selection.ts";
import "./composer-emoji-picker.css";

export const ComposerEmojiModal = createContext<
  ((modal: HTMLDialogElement | null) => void) | null
>(null);

function place(modal: HTMLElement, anchor: HTMLElement, allowSheet: boolean) {
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft ?? 0;
  const top = viewport?.offsetTop ?? 0;
  const width = viewport?.width ?? window.innerWidth;
  const height = viewport?.height ?? window.innerHeight;
  const compact = prefersActionSheet();
  modal.toggleAttribute("data-compact", compact);

  if (compact && allowSheet) {
    const sheet = Math.min(height, Math.max(250, height / 2));
    modal.toggleAttribute("data-short", sheet < 160);
    modal.style.width = `${width}px`;
    modal.style.height = `${sheet}px`;
    modal.style.left = `${left}px`;
    modal.style.top = `${top + height - sheet}px`;
    return;
  }

  const margin = 8;
  const gap = 8;
  const right = left + width;
  const bottom = top + height;
  const bounds = anchor.getBoundingClientRect();
  const above = bounds.top - top - margin - gap;
  const form = allowSheet ? null : anchor.closest("form");
  const footer = form?.querySelector("footer")?.getBoundingClientRect();
  const date = form
    ?.querySelector(".own-status-date input")
    ?.getBoundingClientRect();
  const footerEdge = Math.min(bottom, footer?.top ?? bottom);
  // Keep the left side of the date tappable if the keyboard leaves too
  // little space for even the first emoji row above it.
  const besideDate = date && date.top - top < 180;
  const lowerEdge =
    date && !besideDate ? Math.min(footerEdge, date.top) : footerEdge;
  const heading = form?.closest("dialog")?.querySelector(":scope > header");
  const belowStart = heading
    ? Math.max(bounds.bottom, heading.getBoundingClientRect().bottom)
    : bounds.bottom;
  const below = lowerEdge - belowStart - margin - gap;
  const maxHeight = Math.min(370, Math.max(0, height - 2 * margin));
  const up = above >= maxHeight || above >= below;
  // A short viewport fits a usable grid alongside the trigger.
  const side = Boolean(form && Math.max(above, below) < 180);
  const room = side ? lowerEdge - top - 2 * margin : up ? above : below;
  const paneHeight = Math.max(0, Math.min(maxHeight, room));
  modal.toggleAttribute("data-short", paneHeight < (form ? 240 : 160));
  let start = bounds.left;
  let end = right - margin;
  if (besideDate) {
    // The native calendar trigger sits at the right edge of the date input.
    if (end - date.right >= 220) start = Math.max(start, date.right + gap);
    else {
      start = Math.max(start, date.left + 64);
      end = Math.min(end, date.right - 44);
    }
  }
  if (form && (side || up)) {
    const buttons = heading?.querySelectorAll("button");
    const back = buttons?.item(0);
    const close = buttons?.item(1);
    if (back) start = Math.max(start, back.getBoundingClientRect().right + gap);
    if (close) end = Math.min(end, close.getBoundingClientRect().left - gap);
  }
  if (side) {
    start = Math.max(start, bounds.right + gap);
    const field = anchor.parentElement?.querySelector("input");
    if (field) end = Math.min(end, field.getBoundingClientRect().right - 44);
  }
  const row =
    (side || !up) &&
    form?.querySelector(".window-select__trigger, .own-status-choice");
  if (row) end = Math.min(end, row.getBoundingClientRect().right - 44);
  const maxWidth = form
    ? end - Math.max(left + margin, start)
    : width - 2 * margin;
  const paneWidth = Math.min(348, Math.max(0, maxWidth));
  const rightAligned =
    !form && bounds.left + bounds.width / 2 > left + width / 2;
  const x = rightAligned ? bounds.right - paneWidth : start;
  const y = side
    ? Math.min(bounds.top, lowerEdge - margin - paneHeight)
    : up
      ? bounds.top - paneHeight - gap
      : belowStart + gap;
  modal.style.width = `${paneWidth}px`;
  modal.style.height = `${paneHeight}px`;
  modal.style.left = `${Math.max(left + margin, Math.min(x, right - paneWidth - margin))}px`;
  modal.style.top = `${Math.max(top + margin, Math.min(y, bottom - paneHeight - margin))}px`;
}

type PaletteProps = {
  title: string;
  anchor: HTMLElement;
  keyboard: boolean;
  search: RefObject<HTMLInputElement | null>;
  composing: boolean;
  close: () => void;
  cancel?: () => void;
  closeLabel?: string;
  header: ReactNode;
  children: ReactNode;
};

function PaletteContent({
  body,
  header,
  closeLabel,
  close,
  children,
}: Pick<PaletteProps, "header" | "closeLabel" | "close" | "children"> & {
  body: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div className="composer-emoji-picker__body" ref={body} tabIndex={-1}>
      <div className="composer-emoji-picker__header">
        {header}
        {closeLabel && <EmojiPaletteDismiss label={closeLabel} close={close} />}
      </div>
      {children}
    </div>
  );
}

export function AnchoredEmojiPalette({
  anchor,
  title,
  keyboard,
  search,
  composing,
  close,
  cancel = close,
  header,
  children,
}: PaletteProps) {
  const panel = useRef<HTMLFieldSetElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const dismiss = useEffectEvent((event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!composing) cancel();
  });
  useLayoutEffect(() => {
    const owner = anchor.closest("dialog");
    const node = panel.current;
    if (!owner || !node) return;
    const measure = () => place(node, anchor, false);
    measure();
    const viewport = window.visualViewport;
    const scroll = anchor.closest(".modal-scroll");
    const observer = new ResizeObserver(measure);
    observer.observe(anchor);
    observer.observe(owner);
    scroll?.addEventListener("scroll", measure);
    window.addEventListener("resize", measure);
    viewport?.addEventListener("scroll", measure);
    viewport?.addEventListener("resize", measure);
    const target = isMobile && !keyboard ? body.current : search.current;
    target?.focus({ preventScroll: true });
    const back = (event: Event) => {
      if (event.target === owner) dismiss(event);
    };
    owner.addEventListener("cancel", back, true);
    return () => {
      owner.removeEventListener("cancel", back, true);
      observer.disconnect();
      scroll?.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
      viewport?.removeEventListener("scroll", measure);
      viewport?.removeEventListener("resize", measure);
    };
  }, [anchor, keyboard, search]);
  return (
    <fieldset
      ref={panel}
      aria-label={title}
      className="composer-emoji-picker own-status-palette"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        if (
          composing ||
          event.nativeEvent.isComposing ||
          event.nativeEvent.keyCode === 229
        )
          return;
        event.preventDefault();
        cancel();
      }}
    >
      <PaletteContent body={body} header={header} close={close}>
        {children}
      </PaletteContent>
    </fieldset>
  );
}

export function EmojiPaletteDialog({
  title,
  anchor,
  keyboard,
  search,
  composing,
  close,
  cancel = close,
  closeLabel,
  header,
  children,
}: PaletteProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const register = useContext(ComposerEmojiModal);

  useLayoutEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    const viewport = window.visualViewport;
    const measure = () => place(modal, anchor, true);
    measure();
    const pointerOnPhone = modal.hasAttribute("data-compact") && !keyboard;
    const target = pointerOnPhone ? body.current : search.current;
    // Set the native dialog's initial focus before opening. Focusing search
    // even briefly on a touch opening can summon the software keyboard.
    target?.setAttribute("autofocus", "");
    const restoreSelection = preserveComposerSelection(anchor);
    anchor.focus({ preventScroll: true });
    register?.(modal);
    modal.showModal();
    if (document.activeElement !== target)
      target?.focus({ preventScroll: true });
    window.addEventListener("resize", measure);
    viewport?.addEventListener("resize", measure);
    viewport?.addEventListener("scroll", measure);
    return () => {
      target?.removeAttribute("autofocus");
      modal.close();
      restoreSelection?.();
      register?.(null);
      window.removeEventListener("resize", measure);
      viewport?.removeEventListener("resize", measure);
      viewport?.removeEventListener("scroll", measure);
    };
  }, [anchor, keyboard, register, search]);

  return createPortal(
    <WindowDialog
      presentation="popover"
      ref={dialog}
      className="composer-emoji-picker"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!composing) cancel();
      }}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !composing &&
          !event.nativeEvent.isComposing &&
          event.nativeEvent.keyCode !== 229
        ) {
          event.preventDefault();
          event.stopPropagation();
          cancel();
        }
      }}
      onBackdropDismiss={close}
    >
      <PaletteContent
        body={body}
        header={header}
        close={close}
        closeLabel={closeLabel}
      >
        {children}
      </PaletteContent>
    </WindowDialog>,
    document.body,
  );
}

export function EmojiPaletteDismiss({
  label,
  close,
  unavailable,
}: {
  label: string;
  close: () => void;
  unavailable?: boolean;
}) {
  return (
    <button
      type="button"
      className="composer-emoji-picker__close"
      aria-label={label}
      data-tooltip={label}
      aria-disabled={unavailable || undefined}
      onClick={() => {
        if (!unavailable) close();
      }}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      >
        <path d="m6 6 12 12m0-12-12 12" />
      </svg>
    </button>
  );
}
