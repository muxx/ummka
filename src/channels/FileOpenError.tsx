import type { ReactNode, Ref } from "react";
import { DraftFileIcon } from "./DraftFileIcon.tsx";
/** Recovery belongs to the selected file. The surrounding list stays interactive. */
export function FileOpenError({
  message,
  children,
  closeLabel,
  onClose,
  ref,
}: {
  message: ReactNode;
  children: ReactNode;
  closeLabel: string;
  onClose: () => void;
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div data-file-open-error className="file-open-error panel-state" ref={ref}>
      <div className="file-open-error__body">
        <p className="panel-state__message" role="alert">
          <DraftFileIcon name="failure" />
          <span>{message}</span>
        </p>
        <div className="file-open-actions">{children}</div>
      </div>
      <button
        type="button"
        className="media-action"
        aria-label={closeLabel}
        onClick={onClose}
      >
        <DraftFileIcon name="close" />
      </button>
    </div>
  );
}
