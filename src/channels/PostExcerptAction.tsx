import { type ReactNode, useId } from "react";

import "./collection-result.css";

// Keep the full-row opener and links inside the excerpt as sibling controls.
export function PostExcerptAction({
  postId,
  search,
  className,
  current,
  disabled,
  open,
  children,
}: {
  postId: string;
  search?: { label: string; description: string };
  className: string;
  current: boolean;
  disabled: boolean;
  open: (button: HTMLButtonElement) => void;
  children: ReactNode;
}) {
  const label = useId();
  const action = useId();
  return (
    <div
      className={`post-excerpt-row ${className}`}
      data-current={current || undefined}
      data-disabled={disabled || undefined}
    >
      <button
        type="button"
        id={action}
        className="post-excerpt-action"
        data-collection-post={search ? undefined : postId}
        data-search-result={search ? postId : undefined}
        aria-label={search?.label}
        aria-describedby={search?.description}
        aria-labelledby={search ? undefined : label}
        aria-current={current || undefined}
        aria-disabled={disabled}
        onClick={(event) => {
          if (!disabled) open(event.currentTarget);
        }}
      />
      <label className="post-excerpt-label" id={label} htmlFor={action}>
        {children}
      </label>
    </div>
  );
}
