import type { ReactNode } from "react";

export function OwnProfileHeading({
  title,
  id,
  detail,
  back,
  dismiss,
  backLabel,
  closeLabel,
}: {
  title: string;
  id: string;
  detail?: ReactNode;
  back: () => void;
  dismiss: () => void;
  backLabel: string;
  closeLabel: string;
}) {
  return (
    <header>
      <button
        type="button"
        className="directory-join-close own-profile-back"
        aria-label={backLabel}
        onClick={back}
      >
        <svg
          viewBox="0 0 16 16"
          width="16"
          height="16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          aria-hidden="true"
        >
          <path d="M13 8H3m0 0 4-4M3 8l4 4" />
        </svg>
      </button>
      <div className="own-profile-heading">
        <h2 id={id} tabIndex={-1}>
          {title}
        </h2>
        {detail}
      </div>
      <button
        type="button"
        className="directory-join-close"
        aria-label={closeLabel}
        onClick={dismiss}
      >
        <svg
          viewBox="0 0 16 16"
          width="16"
          height="16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          aria-hidden="true"
        >
          <path d="m3 3 10 10M13 3 3 13" />
        </svg>
      </button>
    </header>
  );
}
