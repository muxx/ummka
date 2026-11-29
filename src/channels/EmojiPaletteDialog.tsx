import {
  createContext,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useContext,
  useLayoutEffect,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import "./composer-emoji-picker.css";

export const ComposerEmojiModal = createContext<
  ((modal: HTMLDialogElement | null) => void) | null
>(null);

function place(modal: HTMLDialogElement, anchor: HTMLElement) {
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft ?? 0;
  const top = viewport?.offsetTop ?? 0;
  const width = viewport?.width ?? window.innerWidth;
  const height = viewport?.height ?? window.innerHeight;
  const compact = window.matchMedia("(max-width: 740px)").matches;
  modal.toggleAttribute("data-compact", compact);

  if (compact) {
    const sheet = Math.min(height, Math.max(250, height / 2));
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
  const below = bottom - bounds.bottom - margin - gap;
  const maxHeight = Math.min(370, Math.max(0, height - 2 * margin));
  const up = above >= maxHeight || above >= below;
  const paneHeight = Math.min(maxHeight, Math.max(190, up ? above : below));
  const paneWidth = Math.min(348, Math.max(0, width - 2 * margin));
  const rightAligned = bounds.left + bounds.width / 2 > left + width / 2;
  const x = rightAligned ? bounds.right - paneWidth : bounds.left;
  const y = up ? bounds.top - paneHeight - gap : bounds.bottom + gap;
  modal.style.width = `${paneWidth}px`;
  modal.style.height = `${paneHeight}px`;
  modal.style.left = `${Math.max(left + margin, Math.min(x, right - paneWidth - margin))}px`;
  modal.style.top = `${Math.max(top + margin, Math.min(y, bottom - paneHeight - margin))}px`;
}

function onBackdrop(event: MouseEvent<HTMLDialogElement>) {
  if (event.target !== event.currentTarget) return false;
  const { left, right, top, bottom } =
    event.currentTarget.getBoundingClientRect();
  return (
    event.clientX < left ||
    event.clientX > right ||
    event.clientY < top ||
    event.clientY > bottom
  );
}

export function EmojiPaletteDialog({
  title,
  anchor,
  keyboard,
  search,
  composing,
  close,
  children,
}: {
  title: string;
  anchor: HTMLElement;
  keyboard: boolean;
  search: RefObject<HTMLInputElement | null>;
  composing: boolean;
  close: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const beganOutside = useRef(false);
  const register = useContext(ComposerEmojiModal);

  useLayoutEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    const viewport = window.visualViewport;
    const measure = () => place(modal, anchor);
    measure();
    const pointerOnPhone = modal.hasAttribute("data-compact") && !keyboard;
    const target = pointerOnPhone ? body.current : search.current;
    // Set the native dialog's initial focus before opening. Focusing search
    // even briefly on a touch opening can summon the software keyboard.
    target?.setAttribute("autofocus", "");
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
      register?.(null);
      window.removeEventListener("resize", measure);
      viewport?.removeEventListener("resize", measure);
      viewport?.removeEventListener("scroll", measure);
    };
  }, [anchor, keyboard, register, search]);

  return createPortal(
    <dialog
      ref={dialog}
      className="composer-emoji-picker"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        if (!composing) close();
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
          close();
        }
      }}
      onPointerDown={(event) => {
        beganOutside.current = onBackdrop(event);
      }}
      onPointerCancel={() => {
        beganOutside.current = false;
      }}
      onClick={(event) => {
        const dismiss = beganOutside.current && onBackdrop(event);
        beganOutside.current = false;
        if (dismiss) close();
      }}
    >
      <div className="composer-emoji-picker__body" ref={body} tabIndex={-1}>
        {children}
      </div>
    </dialog>,
    document.body,
  );
}
