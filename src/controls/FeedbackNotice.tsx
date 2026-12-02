import { type ReactNode, useLayoutEffect, useRef } from "react";
import "./feedback-notice.css";

export function FeedbackNotice({
  children,
  label,
  actions,
  shown,
  role,
}: {
  children: ReactNode;
  label?: string;
  actions?: ReactNode;
  shown?: boolean;
  role?: "status" | "alert";
}) {
  if (label)
    return (
      <ActionableFeedback label={label} role={role} actions={actions}>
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
}: {
  children: ReactNode;
  label: string;
  actions?: ReactNode;
  role?: "status" | "alert";
}) {
  const notice = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = notice.current;
    if (!element) return;
    const style = element.ownerDocument.documentElement.style;
    const update = () =>
      style.setProperty(
        "--actionable-feedback-offset",
        `${element.getBoundingClientRect().height + 12}px`,
      );
    const observer = new ResizeObserver(update);
    observer.observe(element);
    update();
    return () => {
      observer.disconnect();
      style.removeProperty("--actionable-feedback-offset");
    };
  }, []);
  return (
    <aside
      ref={notice}
      className="workspace-feedback"
      aria-label={label}
      data-actionable
    >
      <p role={role ?? "status"}>{children}</p>
      <div className="workspace-feedback__actions">{actions}</div>
    </aside>
  );
}
