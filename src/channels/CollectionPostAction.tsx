import { type ReactNode, useId } from "react";

// Keep the full-row opener and links inside the excerpt as sibling controls.
export function CollectionPostAction({
  postId,
  className,
  current,
  disabled,
  open,
  children,
}: {
  postId: string;
  className: string;
  current: boolean;
  disabled: boolean;
  open: (button: HTMLButtonElement) => void;
  children: ReactNode;
}) {
  const label = useId();
  return (
    <div
      className={`collection-result ${className}`}
      data-current={current || undefined}
      data-disabled={disabled || undefined}
    >
      <button
        type="button"
        className="collection-post-action"
        data-collection-post={postId}
        aria-labelledby={label}
        aria-current={current || undefined}
        aria-disabled={disabled}
        onClick={(event) => {
          if (!disabled) open(event.currentTarget);
        }}
      />
      <span className="collection-post-label" id={label}>
        {children}
      </span>
    </div>
  );
}
