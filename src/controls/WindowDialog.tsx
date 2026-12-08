import { isTauri } from "@tauri-apps/api/core";
import {
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  type AndroidNavigationInsets,
  readAndroidNavigationInsets,
  syncAndroidSystemBars,
} from "../appearance/android-system-bars.ts";
import { isAndroid, isMobile } from "../build-platform.ts";
import "./window-dialog.css";

type Presentation = "task" | "actions" | "alert" | "screen" | "popover";
type DialogProps = ComponentProps<"dialog">;

function isDialogBackdrop(event: MouseEvent<HTMLDialogElement>) {
  if (event.target !== event.currentTarget) return false;
  const { left, top, right, bottom } =
    event.currentTarget.getBoundingClientRect();
  return (
    event.clientX < left ||
    event.clientX > right ||
    event.clientY < top ||
    event.clientY > bottom
  );
}

export function prefersActionSheet(compact = window.innerWidth <= 740) {
  return (
    isMobile &&
    (compact ||
      (window.innerWidth > window.innerHeight && window.innerHeight <= 740))
  );
}

export function useDialogViewport(dialog: RefObject<HTMLDialogElement | null>) {
  useLayoutEffect(() => {
    const node = dialog.current;
    const viewport = window.visualViewport;
    if (!node || !viewport) return;
    const measure = () => {
      node.style.setProperty(
        "--window-dialog-viewport-height",
        `${viewport.height}px`,
      );
      node.style.setProperty(
        "--window-dialog-viewport-top",
        `${viewport.offsetTop}px`,
      );
    };
    measure();
    viewport.addEventListener("resize", measure);
    viewport.addEventListener("scroll", measure);
    return () => {
      viewport.removeEventListener("resize", measure);
      viewport.removeEventListener("scroll", measure);
    };
  }, [dialog]);
}

export function useModalDialog(
  dialog: RefObject<HTMLDialogElement | null>,
  initialFocus: RefObject<HTMLElement | null>,
  { preventScroll = false }: { preventScroll?: boolean } = {},
) {
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    initialFocus.current?.focus({ preventScroll });
    return () => node.close();
  }, [dialog, initialFocus, preventScroll]);
}

export function DialogCloseButton({
  className,
  label,
  disabled,
  onClick,
}: {
  className: string;
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      className={className}
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      <svg
        viewBox="0 0 16 16"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        aria-hidden="true"
      >
        <path d="m3 3 10 10M13 3 3 13" />
      </svg>
    </button>
  );
}

export function WindowDialog({
  presentation,
  className,
  style,
  onBackdropDismiss,
  onCancel,
  onClick,
  onPointerDown,
  onPointerUp,
  onPointerCancel,
  ...props
}: DialogProps & {
  presentation: Presentation;
  onBackdropDismiss?: () => void;
}) {
  const backdropPress = useRef<{ id: number; released: boolean } | null>(null);
  const [navigation, setNavigation] = useState<AndroidNavigationInsets>();
  const usesAndroidNavigation = isAndroid && presentation === "actions";
  useLayoutEffect(() => {
    if (!usesAndroidNavigation || !isTauri()) return;
    let revision = 0;
    function measure() {
      const request = ++revision;
      void readAndroidNavigationInsets().then(
        (insets) => {
          if (request === revision) setNavigation(insets);
        },
        (error) => {
          if (request === revision)
            console.error("Could not read Android navigation insets", error);
        },
      );
    }
    measure();
    window.addEventListener("resize", measure);
    return () => {
      revision++;
      window.removeEventListener("resize", measure);
    };
  }, [usesAndroidNavigation]);
  const insetStyle = {
    ...style,
    ...(usesAndroidNavigation &&
      navigation && {
        "--window-dialog-safe-bottom": `${navigation.bottom}px`,
        "--window-dialog-safe-left": `${navigation.left}px`,
        "--window-dialog-safe-right": `${navigation.right}px`,
      }),
  };
  useLayoutEffect(() => {
    if (!isAndroid || presentation !== "screen" || props.inert) return;
    // The parent opens the native dialog in its layout effect. Sample after both
    // effects, and again after removal when Back reveals the previous surface.
    queueMicrotask(syncAndroidSystemBars);
    return () => queueMicrotask(syncAndroidSystemBars);
  }, [presentation, props.inert]);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Keyboard users dismiss the dialog with Escape or its close controls.
    <dialog
      {...props}
      style={insetStyle}
      onCancel={(event) => {
        if (event.target === event.currentTarget) onCancel?.(event);
      }}
      onPointerDown={(event) => {
        onPointerDown?.(event);
        backdropPress.current =
          event.isPrimary &&
          event.button === 0 &&
          !event.defaultPrevented &&
          isDialogBackdrop(event)
            ? { id: event.pointerId, released: false }
            : null;
      }}
      onPointerUp={(event) => {
        onPointerUp?.(event);
        const press = backdropPress.current;
        // A compatibility click can report the touch's starting coordinates.
        if (press?.id === event.pointerId)
          press.released = !event.defaultPrevented && isDialogBackdrop(event);
      }}
      onPointerCancel={(event) => {
        backdropPress.current = null;
        onPointerCancel?.(event);
      }}
      onClick={(event) => {
        onClick?.(event);
        const dialog = event.currentTarget;
        const dismiss =
          backdropPress.current?.released &&
          dialog.open &&
          !event.defaultPrevented &&
          event.detail > 0 &&
          event.target === dialog;
        backdropPress.current = null;
        if (!dismiss) return;
        event.stopPropagation();
        if (onBackdropDismiss) onBackdropDismiss();
        else if (
          dialog.dispatchEvent(new Event("cancel", { cancelable: true }))
        )
          dialog.close();
      }}
      onToggle={(event) => {
        props.onToggle?.(event);
        if (isAndroid && presentation === "screen") syncAndroidSystemBars();
      }}
      className={className ? `window-dialog ${className}` : "window-dialog"}
      data-presentation={isMobile ? presentation : undefined}
      data-platform={isMobile ? (isAndroid ? "android" : "ios") : undefined}
    />
  );
}

export function PromptDialog({
  presentation = "task",
  heading,
  close,
  cancel,
  action,
  className,
  children,
  onKeyDown,
  ...props
}: DialogProps & {
  heading: ReactNode;
  presentation?: "task" | "alert";
  close?: ReactNode;
  cancel?: ReactNode;
  action?: ReactNode;
  onBackdropDismiss?: () => void;
}) {
  const toolbar = presentation === "task" && isMobile && !isAndroid;
  return (
    <WindowDialog
      {...props}
      presentation={presentation}
      className={className ? `modal-layout ${className}` : "modal-layout"}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.key === "Enter" && event.repeat) event.preventDefault();
      }}
    >
      <header
        className="window-dialog__heading"
        data-confirmation-toolbar={toolbar || undefined}
      >
        {toolbar ? cancel : null}
        {heading}
        {toolbar ? action : close}
      </header>
      {children}
      {!toolbar && (cancel || action) && (
        <footer className="window-dialog__actions">
          {cancel}
          {action}
        </footer>
      )}
    </WindowDialog>
  );
}
