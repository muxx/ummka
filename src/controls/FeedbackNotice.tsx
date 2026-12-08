import { type ReactNode, useLayoutEffect, useRef } from "react";
import "./feedback-notice.css";

export function FeedbackNotice({
  children,
  label,
  actions,
  shown,
  role,
  reserveSpace = true,
  above,
}: {
  children: ReactNode;
  label?: string;
  actions?: ReactNode;
  shown?: boolean;
  role?: "status" | "alert";
  reserveSpace?: boolean;
  above?: string;
}) {
  if (label)
    return (
      <ActionableFeedback
        label={label}
        role={role}
        actions={actions}
        reserveSpace={reserveSpace}
        above={above}
      >
        {children}
      </ActionableFeedback>
    );
  return (
    <span
      className="workspace-feedback"
      data-shown={shown}
      aria-hidden={shown === false || undefined}
      role={role}
    >
      {children}
    </span>
  );
}

function ActionableFeedback({
  children,
  label,
  actions,
  role,
  reserveSpace,
  above,
}: {
  children: ReactNode;
  label: string;
  actions?: ReactNode;
  role?: "status" | "alert";
  reserveSpace: boolean;
  above?: string;
}) {
  const notice = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = notice.current;
    if (!element) return;
    const document = element.ownerDocument;
    const root = document.documentElement;
    let protectedElements = new Set<Element>();
    const update = () => {
      root.style.setProperty(
        "--actionable-feedback-offset",
        `${element.getBoundingClientRect().height + 12}px`,
      );
      if (above) {
        const viewportBottom = root.clientHeight;
        let boundary = viewportBottom;
        for (const control of protectedElements) {
          const box = control.getBoundingClientRect();
          if (box.height > 0) boundary = Math.min(boundary, box.top);
        }
        root.style.setProperty(
          "--actionable-feedback-inset",
          `${viewportBottom - boundary + 8}px`,
        );
      }
    };
    const observer = new ResizeObserver(update);
    observer.observe(element);
    if (reserveSpace) root.setAttribute("data-actionable-feedback", "");
    let watch: MutationObserver | undefined;
    if (above) {
      const watchElements = () => {
        const next = new Set(document.querySelectorAll(above));
        for (const control of protectedElements)
          if (!next.has(control)) observer.unobserve(control);
        for (const control of next)
          if (!protectedElements.has(control)) observer.observe(control);
        protectedElements = next;
        update();
      };
      watch = new MutationObserver(watchElements);
      watch.observe(document.body, { childList: true, subtree: true });
      observer.observe(root);
      document.addEventListener("scroll", update, true);
      watchElements();
    } else update();
    return () => {
      observer.disconnect();
      watch?.disconnect();
      if (above) document.removeEventListener("scroll", update, true);
      if (reserveSpace) root.removeAttribute("data-actionable-feedback");
      root.style.removeProperty("--actionable-feedback-offset");
      if (above) root.style.removeProperty("--actionable-feedback-inset");
    };
  }, [above, reserveSpace]);
  return (
    <aside
      ref={notice}
      className="workspace-feedback"
      aria-label={label}
      data-actionable
      data-overlay={!reserveSpace || undefined}
    >
      <p role={role ?? "status"}>{children}</p>
      <div className="workspace-feedback__actions">{actions}</div>
    </aside>
  );
}
