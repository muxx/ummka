import type { ComponentProps } from "react";
import "../controls/text-action.css";
import "./page-edge.css";

export function PageEdge({
  surface,
  description,
  loading,
  failed,
  announce = failed ? "alert" : "status",
  className = "",
  children,
  ...props
}: ComponentProps<"div"> & {
  surface: "history" | "list";
  description?: string;
  loading?: boolean;
  failed?: boolean;
  announce?: "alert" | "status" | false;
}) {
  return (
    <div
      {...props}
      tabIndex={-1}
      className={`page-edge page-edge--${surface} ${className}`.trimEnd()}
      data-loading={loading || undefined}
      data-failed={failed || undefined}
    >
      {description !== undefined && (
        <span className="page-edge__caption" role={announce || undefined}>
          {description}
        </span>
      )}
      {children}
    </div>
  );
}
