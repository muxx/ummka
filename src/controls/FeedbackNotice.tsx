import type { ReactNode } from "react";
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
      <aside className="workspace-feedback" aria-label={label} data-actionable>
        <p role={role ?? "status"}>{children}</p>
        <div className="workspace-feedback__actions">{actions}</div>
      </aside>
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
