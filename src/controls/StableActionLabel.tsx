import "./stable-action-label.css";

/** Keep adjacent actions in place as the button reports progress. */
export function StableActionLabel({
  children,
  labels,
}: {
  children: string;
  labels: string[];
}) {
  return (
    <span className="stable-action-label">
      <span>{children}</span>
      {labels.map((label) => (
        <span key={label} aria-hidden="true" data-label={label} />
      ))}
    </span>
  );
}
