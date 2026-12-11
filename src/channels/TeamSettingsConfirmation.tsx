import { useId, useRef } from "react";
import { createPortal } from "react-dom";
import { PromptDialog, useModalDialog } from "../controls/WindowDialog.tsx";

export function TeamSettingsConfirmation({
  titleText,
  description,
  cancelLabel,
  confirmLabel,
  close,
  onDismiss = close,
  confirm,
}: {
  titleText: string;
  description: string;
  cancelLabel: string;
  confirmLabel: string;
  close: () => void;
  onDismiss?: () => void;
  confirm: () => void;
}) {
  const title = useId();
  const note = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useModalDialog(dialog, cancel);
  function finish(next: () => void) {
    dialog.current?.close();
    next();
  }
  return createPortal(
    <PromptDialog
      ref={dialog}
      presentation="alert"
      className="team-settings-confirmation"
      aria-labelledby={title}
      aria-describedby={note}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        finish(onDismiss);
      }}
      onBackdropDismiss={() => finish(onDismiss)}
      heading={<h2 id={title}>{titleText}</h2>}
      cancel={
        <button
          ref={cancel}
          type="button"
          className="form-action"
          onClick={() => finish(close)}
        >
          {cancelLabel}
        </button>
      }
      action={
        <button
          type="button"
          className="form-action"
          data-tone="danger"
          onClick={() => finish(confirm)}
        >
          {confirmLabel}
        </button>
      }
    >
      <div className="modal-scroll">
        <p id={note}>{description}</p>
      </div>
    </PromptDialog>,
    document.body,
  );
}
