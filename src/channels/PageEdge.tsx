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
          className="page-edge__caption"
          role={progress ? undefined : announce || undefined}
        >
          {description}
        </span>
      )}
      {children}
    </>
  );
  return (
    <div
      {...props}
      tabIndex={-1}
      className={`page-edge page-edge--${surface} ${className}`.trimEnd()}
      data-loading={loading || !!progress || undefined}
      data-failed={failed || undefined}
    >
      {surface === "history" ? (
        <>
          <div
            className="page-edge__line"
            aria-hidden={progress ? true : undefined}
          >
            {content}
          </div>
          {progress && (
            <div className="page-edge__line">
              <span
                className="page-edge__caption page-edge__progress"
                role="status"
              >
                {progress}
              </span>
            </div>
          )}
        </>
      ) : (
        content
      )}
    </div>
  );
}
