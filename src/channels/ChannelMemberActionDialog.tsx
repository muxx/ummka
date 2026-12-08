import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useModalDialog, WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { ChannelMemberAction } from "../mattermost/channel-membership-write.ts";
import { ContextPanelHeader } from "./ContextPanelHeader.tsx";
import { channelMemberManagementCopy } from "./channel-member-management-copy.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

export function ChannelMemberActionDialog({
  account,
  channelId,
  userId,
  name,
  room,
  admin,
  canRole,
  canRemove,
  online,
  language,
  close,
  changed,
  sessionIssue,
}: {
  account: Pick<
    WorkspaceConnection,
    "changeChannelMember" | "readChannelMemberState"
  >;
  channelId: string;
  userId: string;
  name: string;
  room: string;
  admin: boolean;
  canRole: boolean;
  canRemove: boolean;
  online: boolean;
  language: EntryLanguage;
  close: () => void;
  changed: (removed: boolean) => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const title = useId();
  const t = channelMemberManagementCopy[language];
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const operation = useRef<AbortController | null>(null);
  const [action, setAction] = useState<ChannelMemberAction>();
  const [hold, setHold] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  useModalDialog(dialog, cancel);
  useLayoutEffect(() => () => operation.current?.abort(), []);
  useLayoutEffect(() => {
    if (action?.kind === "remove") cancel.current?.focus();
  }, [action]);

  function dismiss() {
    if (!operation.current) close();
  }
  async function apply(target: ChannelMemberAction) {
    if (operation.current) return;
    if (
      !online ||
      (!hold && (target.kind === "role" ? !canRole : !canRemove))
    ) {
      setStatus(t.permission);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    operation.current = controller;
    setAction(target);
    setBusy(true);
    const address = { channelId, userId };
    try {
      if (hold) {
        const observed = await account.readChannelMemberState(address, signal);
        signal.throwIfAborted();
        const done =
          target.kind === "remove"
            ? observed.kind === "absent"
            : target.kind === "role" &&
              observed.kind === "member" &&
              observed.admin === target.admin;
        setHold(false);
        if (done || observed.kind === "absent")
          changed(observed.kind === "absent");
        else setStatus(t.notApplied);
        return;
      }
      const result = await account.changeChannelMember(address, target, signal);
      signal.throwIfAborted();
      if (result.kind === "applied") changed(target.kind === "remove");
      else if (result.kind === "unconfirmed") {
        setHold(true);
        setStatus(t.unconfirmed);
      } else if (result.kind === "unauthorized") sessionIssue("unauthorized");
      else setStatus(result.refusal.status === 403 ? t.permission : t.failed);
    } catch (error) {
      if (signal.aborted) return;
      const failure = workspaceFailure(error, "network");
      if (failure === "unauthorized" || failure === "session")
        sessionIssue(failure);
      setStatus(hold ? t.unconfirmed : t.failed);
    } finally {
      if (operation.current === controller) operation.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  return createPortal(
    <WindowDialog
      ref={dialog}
      presentation={action?.kind === "remove" ? "alert" : "actions"}
      className="own-post-dialog channel-member-action-dialog"
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onBackdropDismiss={dismiss}
    >
      <ContextPanelHeader
        id={title}
        title={action?.kind === "remove" ? t.removeQuestion : name}
        dialog
      />
      <div className="own-post-dialog__body">
        {action?.kind === "remove" && (
          <p className="own-post-dialog__note">
            <bdi>{name}</bdi> · {room}
          </p>
        )}
        {status && (
          <p className="own-post-dialog__problem" role="status">
            {status}
          </p>
        )}
      </div>
      <div className="own-post-dialog__footer">
        <button ref={cancel} type="button" disabled={busy} onClick={dismiss}>
          {t.cancel}
        </button>
        {!action && canRole && (
          <button
            type="button"
            disabled={!online}
            onClick={() => void apply({ kind: "role", admin: !admin })}
          >
            {admin ? t.demote : t.promote}
          </button>
        )}
        {!action && canRemove && (
          <button
            type="button"
            className="own-post-danger"
            disabled={!online}
            onClick={() => setAction({ kind: "remove" })}
          >
            {t.remove}
          </button>
        )}
        {action && (
          <button
            type="button"
            className={
              action.kind === "remove" && !hold ? "own-post-danger" : undefined
            }
            disabled={
              busy ||
              !online ||
              (!hold && (action.kind === "remove" ? !canRemove : !canRole))
            }
            onClick={() => void apply(action)}
          >
            {busy
              ? t.working
              : hold
                ? t.check
                : action.kind === "remove"
                  ? t.remove
                  : t.retry}
          </button>
        )}
      </div>
    </WindowDialog>,
    document.body,
  );
}
