import type { Ref } from "react";
import {
  guardButtonActivation,
  pressStart,
  startedDisabled,
} from "../controls/button-activation.ts";

export function MemberRowAction({
  label,
  busy,
  open,
  ref,
}: {
  label: string;
  busy: boolean;
  open: (button: HTMLButtonElement) => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      type="button"
      ref={ref}
      className="channels-icon-action channel-member-action"
      data-channel-list-action=""
      aria-haspopup="dialog"
      aria-label={label}
      aria-disabled={busy || undefined}
      {...pressStart}
      onKeyDown={(event) => guardButtonActivation(event, busy)}
      onClick={(event) => {
        if (!busy && !startedDisabled(event)) open(event.currentTarget);
      }}
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="currentColor"
        aria-hidden="true"
      >
        <circle cx="5" cy="12" r="1.5" />
        <circle cx="12" cy="12" r="1.5" />
        <circle cx="19" cy="12" r="1.5" />
      </svg>
    </button>
  );
}
