import type { ComponentProps, ReactNode, Ref } from "react";
import "./panel-styles.css";

export function PanelState({
  className,
  variant,
  title,
  titleRef,
  message,
  action,
  role,
  quiet,
  ref,
}: {
  className?: string;
  variant: "pending" | "empty" | "error" | "offline" | "refresh" | "stale";
  title?: ReactNode;
  titleRef?: Ref<HTMLHeadingElement>;
  message?: string;
  action?: ReactNode;
  role?: "status" | "alert";
  quiet?: boolean;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      className={`panel-state panel-state--${variant}${className ? ` ${className}` : ""}`}
      data-quiet={quiet || undefined}
      role={title ? role : undefined}
      tabIndex={ref ? -1 : undefined}
      ref={ref}
    >
      {title && (
        <h3
          className="panel-state__title"
          ref={titleRef}
          tabIndex={titleRef ? -1 : undefined}
        >
          {title}
        </h3>
      )}
      {message !== undefined && (
        <p className="panel-state__message" role={title ? undefined : role}>
          {message}
        </p>
      )}
      {action}
    </div>
  );
}

export function ReadingPaneLoading({ message }: { message: string }) {
  return (
    <div className="reading-pane-loading">
      <PanelState variant="pending" role="status" message={message} />
    </div>
  );
}

export function PanelRetry(
  props: Omit<ComponentProps<"button">, "type" | "className">,
) {
  return <button {...props} type="button" className="panel-state__action" />;
}
