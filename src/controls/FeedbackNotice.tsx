import { type ReactNode, useLayoutEffect, useRef } from "react";
import "./feedback-notice.css";

export function FeedbackNotice({
  children,
  label,
  actions,
  shown,
  role,
  reserveSpace = true,
}: {
  children: ReactNode;
  label?: string;
  actions?: ReactNode;
  shown?: boolean;
  role?: "status" | "alert";
  reserveSpace?: boolean;
}) {
  if (label)
    return (
      <ActionableFeedback
        label={label}
        role={role}
        actions={actions}
        reserveSpace={reserveSpace}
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
}: {
  children: ReactNode;
  label: string;
  actions?: ReactNode;
  role?: "status" | "alert";
  reserveSpace: boolean;
}) {
  const notice = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = notice.current;
    if (!element) return;
    const root = element.ownerDocument.documentElement;
    const update = () =>
      root.style.setProperty(
        "--actionable-feedback-offset",
        `${element.getBoundingClientRect().height + 12}px`,
      );
    const observer = new ResizeObserver(update);
    observer.observe(element);
    if (reserveSpace) root.setAttribute("data-actionable-feedback", "");
    update();
    return () => {
      observer.disconnect();
      if (reserveSpace) root.removeAttribute("data-actionable-feedback");
      root.style.removeProperty("--actionable-feedback-offset");
    };
  }, [reserveSpace]);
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
