import type { ReactNode } from "react";
import { DialogCloseButton } from "../controls/WindowDialog.tsx";

export function OwnProfileHeading({
  title,
  id,
  detail,
  card = false,
  back,
  dismiss,
  backLabel,
  closeLabel,
}: {
  title: string;
  id: string;
  detail?: ReactNode;
  card?: boolean;
  back: () => void;
  dismiss: () => void;
  backLabel: string;
  closeLabel: string;
}) {
  const Heading = card ? "div" : "header";
  return (
    <Heading className={card ? "profile-card-controls" : undefined}>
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
      <div
        className={
          card ? "profile-card-clock-description" : "own-profile-heading"
        }
      >
        <h2 id={id} tabIndex={-1}>
          {title}
        </h2>
        {detail}
      </div>
      <DialogCloseButton
        className="directory-join-close"
        label={closeLabel}
        onClick={dismiss}
      />
    </Heading>
  );
}
