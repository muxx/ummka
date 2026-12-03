import {
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
} from "react";
import { syncAndroidSystemBars } from "../appearance/android-system-bars.ts";
import { isAndroid, isMobile } from "../build-platform.ts";
import "./window-dialog.css";

type Presentation = "task" | "actions" | "alert" | "screen";
type DialogProps = ComponentProps<"dialog">;

export function prefersActionSheet(compact = window.innerWidth <= 740) {
  return (
    isMobile &&
    (compact ||
      (window.innerWidth > window.innerHeight && window.innerHeight <= 740))
  );
}

export function WindowDialog({
  presentation,
  className,
  ...props
}: DialogProps & { presentation: Presentation }) {
  useLayoutEffect(() => {
    if (!isAndroid || presentation !== "screen") return;
    // The parent opens the native dialog in its layout effect. Sample after both
    // effects, and again after removal when Back reveals the previous surface.
    queueMicrotask(syncAndroidSystemBars);
    return () => queueMicrotask(syncAndroidSystemBars);
  }, [presentation]);
  return (
    <dialog
      {...props}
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

export function isDialogBackdrop(event: MouseEvent<HTMLDialogElement>) {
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

export function PromptDialog({
  presentation = "task",
  heading,
  close,
  cancel,
  action,
  className,
  children,
  onClick,
  onKeyDown,
  onPointerDown,
  onPointerCancel,
  ...props
}: DialogProps & {
  heading: ReactNode;
  presentation?: "task" | "alert";
  close?: ReactNode;
  cancel?: ReactNode;
  action?: ReactNode;
}) {
  const toolbar = presentation === "task" && isMobile && !isAndroid;
  const pressedBackdrop = useRef(false);
  return (
    <WindowDialog
      {...props}
      presentation={presentation}
      className={className ? `modal-layout ${className}` : "modal-layout"}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.key === "Enter" && event.repeat) event.preventDefault();
      }}
      onPointerDown={(event) => {
        onPointerDown?.(event);
        pressedBackdrop.current =
          !event.defaultPrevented && isDialogBackdrop(event);
      }}
      onPointerCancel={(event) => {
        onPointerCancel?.(event);
        pressedBackdrop.current = false;
      }}
      onClick={(event) => {
        onClick?.(event);
        const dismiss =
          pressedBackdrop.current &&
          !event.defaultPrevented &&
          event.detail > 0 &&
          isDialogBackdrop(event);
        pressedBackdrop.current = false;
        if (dismiss)
          event.currentTarget.dispatchEvent(
            new Event("cancel", { cancelable: true }),
          );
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
