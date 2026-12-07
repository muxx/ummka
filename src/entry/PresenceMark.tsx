import type { OwnPresence } from "../channels/use-own-presence.ts";

export function PresenceMark({ status }: { status?: OwnPresence }) {
  return (
    <span
      aria-hidden="true"
      className="presence-mark"
      data-presence={status ?? "unknown"}
    />
  );
}
