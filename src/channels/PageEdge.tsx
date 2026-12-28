import type { ComponentProps } from "react";
import "../controls/text-action.css";
import "./page-edge.css";

export function PageEdge({
  surface,
  description,
  loading,
  progress,
  failed,
  announce = failed ? "alert" : "status",
  className = "",
  children,
  ...props
}: ComponentProps<"div"> & {
  surface: "history" | "list";
  description?: string;
  loading?: boolean;
  progress?: string;
  failed?: boolean;
  announce?: "alert" | "status" | false;
}) {
  const content = (
    <>
      {description !== undefined && (
        <span
          className={
            progress
              ? "page-edge__caption page-edge__progress"
              : "page-edge__caption"
          }
          role={announce || undefined}
        >
          {progress ?? description}
        </span>
      )}
      {!progress && children}
    </>
  );
  return (
    <div
      {...props}
      tabIndex={-1}
      className={`page-edge page-edge--${surface} ${className}`.trimEnd()}
      data-loading={loading || undefined}
      data-failed={failed || undefined}
    >
      {surface === "history" ? (
        <>
          <div className="page-edge__line">
            <div className="page-edge__content">{content}</div>
          </div>
          {progress && (
            <div className="page-edge__line" aria-hidden="true">
              <div className="page-edge__content">
                <span className="page-edge__caption">{description}</span>
                {children}
              </div>
            </div>
          )}
        </>
      ) : (
        content
      )}
    </div>
  );
}
