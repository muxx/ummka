import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { ContextPanelHeader } from "./ContextPanelHeader.tsx";
import type { channelMemberManagementCopy } from "./channel-member-management-copy.ts";
import { SidebarActionMenu, SidebarMenuItem } from "./SidebarActionMenu.tsx";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

type MemberAction = { kind: "remove" } | { kind: "role"; admin: boolean };
type MemberCopy = Pick<
  typeof channelMemberManagementCopy.en,
  | "working"
  | "check"
  | "retry"
  | "promote"
  | "demote"
  | "remove"
  | "cancel"
  | "permission"
  | "notApplied"
  | "unconfirmed"
  | "failed"
  | "removeQuestion"
  | "confirmRemove"
>;

export function MemberActionDialog({
  change,
  read,
  copy: t,
  name,
  room,
  admin,
  canRole,
  canRemove,
  online,
  language,
  origin,
  compact,
  close,
  changed,
  ineligible,
  departed,
  hiddenResult,
  recovery,
  sessionIssue,
}: {
  change: (
    action: MemberAction,
    signal: AbortSignal,
  ) => ReturnType<WorkspaceConnection["changeChannelMember"]>;
  read: (
    signal: AbortSignal,
  ) => ReturnType<
    | WorkspaceConnection["readChannelMemberState"]
    | WorkspaceConnection["readTeamMemberState"]
  >;
  copy: MemberCopy;
  name: string;
  room: string;
  admin: boolean;
  canRole: boolean;
  canRemove: boolean;
  online: boolean;
  language: EntryLanguage;
  origin: HTMLButtonElement;
  compact: boolean;
  close: (refresh?: MemberAction) => void;
  changed: (removed: boolean, admin?: boolean) => void;
  ineligible: () => void;
  departed: () => void;
  hiddenResult?: (action: MemberAction) => void;
  recovery?: {
    action?: MemberAction;
    status: string;
    remember: (action?: MemberAction) => void;
  };
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const operation = useRef<AbortController | null>(null);
  const [action, setAction] = useState(recovery?.action);
  const [hold, setHold] = useState(Boolean(recovery?.action));
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(recovery?.action ? recovery.status : "");
  const anchor = useCallback(() => origin, [origin]);
  const confirmingRemoval = action?.kind === "remove";
  useLayoutEffect(() => () => operation.current?.abort(), []);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!confirmingRemoval || !node) return;
    node.showModal();
    cancel.current?.focus();
    return () => node.close();
  }, [confirmingRemoval]);

  function dismiss() {
    if (!operation.current) close(hold ? action : undefined);
  }
  async function apply(target: MemberAction) {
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
    try {
      if (hold) {
        const observed = await read(signal);
        signal.throwIfAborted();
        if (observed.kind === "hidden") {
          hiddenResult?.(target);
          return;
        }
        recovery?.remember(undefined);
        if (
          target.kind === "role" &&
          observed.kind === "member" &&
          "guest" in observed &&
          observed.guest
        ) {
          ineligible();
          return;
        }
        const done =
          target.kind === "remove"
            ? observed.kind === "absent"
            : target.kind === "role" &&
              observed.kind === "member" &&
              observed.admin === target.admin;
        setHold(false);
        if (done || observed.kind === "absent")
          changed(
            observed.kind === "absent",
            target.kind === "role" && done ? target.admin : undefined,
          );
        else setStatus(t.notApplied);
        return;
      }
      recovery?.remember(target);
      const result = await change(target, signal);
      signal.throwIfAborted();
      if (result.kind !== "unconfirmed") recovery?.remember(undefined);
      if (result.kind === "applied")
        changed(
          target.kind === "remove",
          target.kind === "role" ? target.admin : undefined,
        );
      else if (result.kind === "ineligible") ineligible();
      else if (result.kind === "absent") departed();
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
      if (recovery) setHold(true);
      setStatus(hold || recovery ? t.unconfirmed : t.failed);
    } finally {
      if (operation.current === controller) operation.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  if (!confirmingRemoval) {
    const role = { kind: "role", admin: !admin } as const;
    return createPortal(
      <SidebarActionMenu
        id={title}
        title={name}
        icon="user"
        compact={compact}
        language={language}
        anchor={anchor}
        align="right"
        busy={busy}
        dismiss={dismiss}
        closeLabel={t.cancel}
      >
        {(canRole || hold) && (
          <SidebarMenuItem
            icon="user"
            label={
              busy
                ? t.working
                : hold
                  ? t.check
                  : action
                    ? t.retry
                    : admin
                      ? t.demote
                      : t.promote
            }
            disabled={!online}
            onClick={() => void apply(action ?? role)}
          />
        )}
        {!busy && !hold && canRemove && (
          <SidebarMenuItem
            icon="trash"
            label={t.remove}
            disabled={!online}
            destructive
            onClick={() => {
              setStatus("");
              setAction({ kind: "remove" });
            }}
          />
        )}
        {status && (
          <p className="own-post-dialog__problem" role="status">
            {status}
          </p>
        )}
      </SidebarActionMenu>,
      document.body,
    );
  }
  return createPortal(
    <WindowDialog
      ref={dialog}
      presentation="alert"
      className="own-post-dialog"
      aria-labelledby={title}
      onKeyDown={(event) => {
        if (event.target instanceof HTMLButtonElement)
          guardButtonActivation(
            event,
            event.target.getAttribute("aria-disabled") === "true",
          );
      }}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onBackdropDismiss={dismiss}
    >
      <ContextPanelHeader id={title} title={t.removeQuestion} dialog />
      <div className="own-post-dialog__body">
        <p className="own-post-dialog__note">
          <bdi>{name}</bdi> · {room}
        </p>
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
        <button
          type="button"
          className={hold ? undefined : "own-post-danger"}
          aria-disabled={busy || !online || (!hold && !canRemove) || undefined}
          aria-busy={busy || undefined}
          onClick={() => void apply(action)}
        >
          {busy ? t.working : hold ? t.check : t.confirmRemove}
        </button>
      </div>
    </WindowDialog>,
    document.body,
  );
}
