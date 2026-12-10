import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isMobile } from "../build-platform.ts";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { StableActionLabel } from "../controls/StableActionLabel.tsx";
import {
  DialogCloseButton,
  useDialogViewport,
  useModalDialog,
  WindowDialog,
} from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import {
  invalidateTeamInvitation,
  isClosingTeamAccess,
  type TeamAccessVerification,
  type TeamIconVerification,
  type TeamInviteVerification,
} from "../entry/team-settings-verifications.ts";
import type { VerifiedTeamIcon } from "../mattermost/joined-teams.ts";
import type { TeamProfilePatch } from "../mattermost/team-profile.ts";
import { revealInForm } from "./reveal-in-form.ts";
import {
  type TeamAccessAccount,
  TeamAccessSettings,
} from "./TeamAccessSettings.tsx";
import {
  TeamIconEditor,
  type TeamIconEditorAccount,
} from "./TeamIconEditor.tsx";
import {
  TeamInviteRotation,
  type TeamInviteRotationAccount,
} from "./TeamInviteRotation.tsx";
import { teamProfileDialogCopy } from "./team-profile-dialog-copy.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";
import "./create-team-channel.css";
import "./team-profile-dialog.css";

type Account = Pick<
  WorkspaceConnection,
  "readTeamProfile" | "patchTeamProfile"
>;
type Profile = NonNullable<Awaited<ReturnType<Account["readTeamProfile"]>>>;
type Field = keyof Profile;
type Editor = { initial: Profile; draft: Profile; conflict?: TeamProfilePatch };
type Pending =
  | { kind: "verify"; patch: TeamProfilePatch }
  | { kind: "refresh"; resumeEditing?: true };

function sameDescription(left: string, right: string) {
  // A textarea exposes line breaks as LF even if Mattermost stores CRLF or CR.
  return left.replace(/\r\n?/g, "\n") === right.replace(/\r\n?/g, "\n");
}

export function TeamProfileDialog({
  account,
  teamId,
  menuName,
  allowed,
  online,
  language,
  icon,
  inviteRotation,
  access,
  opener,
  refresh,
  close,
  sessionIssue,
}: {
  account: Account;
  teamId: string;
  menuName: string;
  allowed: boolean;
  online: boolean;
  language: EntryLanguage;
  icon?: {
    account: TeamIconEditorAccount;
    name: string;
    version?: number;
    revision?: number;
    verifications: Map<string, TeamIconVerification>;
  };
  inviteRotation?: {
    account: TeamInviteRotationAccount;
    verifications: Map<string, TeamInviteVerification>;
    invalidatedLinks: Map<string, Set<string>>;
  };
  access?: {
    account: TeamAccessAccount;
    verifications: Map<string, TeamAccessVerification>;
    invalidatedLinks: Map<string, Set<string>>;
    expectedLinks: Map<string, string>;
  };
  opener: HTMLButtonElement;
  refresh: (
    signal: AbortSignal,
    verifiedIcon?: VerifiedTeamIcon,
  ) => Promise<boolean>;
  close: () => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const text = teamProfileDialogCopy[language];
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const descriptionInput = useRef<HTMLTextAreaElement>(null);
  const fields = useRef<HTMLDivElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const pointerAction = useRef<HTMLButtonElement | null>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [working, setWorking] = useState<
    "reading" | "saving" | "checking" | null
  >(null);
  const previousWork = useRef(working);
  const [pending, setPending] = useState<Pending>();
  const [message, setMessage] = useState("");
  const [issue, setIssue] = useState<{ field: Field }>();
  const [unavailable, setUnavailable] = useState(false);
  const [iconWorking, setIconWorking] = useState(false);
  const [rotationWorking, setRotationWorking] = useState(false);
  const [accessWorking, setAccessWorking] = useState(false);
  const [linkRevision, setLinkRevision] = useState(0);
  const invitation = useRef<string>(undefined);
  const [accessClosure, setAccessClosure] = useState(() =>
    isClosingTeamAccess(access?.verifications.get(teamId)),
  );
  const teamActionWorking = iconWorking || rotationWorking || accessWorking;
  const locked = !allowed || unavailable;
  const profileBlocked = locked || !online || working !== null;
  const blocked = profileBlocked || teamActionWorking;
  const status = locked
    ? text.unavailable
    : working
      ? ""
      : !online
        ? text.offline
        : message;

  useModalDialog(dialog, heading, { preventScroll: true });
  useDialogViewport(dialog);
  const hasEditor = editor !== null;
  useLayoutEffect(() => {
    const name = titleInput.current;
    const body = fields.current;
    if (
      hasEditor &&
      !isMobile &&
      name &&
      body &&
      heading.current?.ownerDocument.activeElement === heading.current
    ) {
      const field = name.getBoundingClientRect();
      const viewport = body.getBoundingClientRect();
      if (field.top >= viewport.top && field.bottom <= viewport.bottom)
        name.focus({ preventScroll: true });
    }
  }, [hasEditor]);
  useLayoutEffect(() => {
    if (pending) submitButton.current?.focus({ preventScroll: true });
  }, [pending]);
  useLayoutEffect(() => {
    if (!issue) return;
    const input =
      issue.field === "displayName"
        ? titleInput.current
        : descriptionInput.current;
    input?.focus({ preventScroll: true });
  }, [issue]);
  useLayoutEffect(() => {
    const finishedWork = previousWork.current !== null && working === null;
    previousWork.current = working;
    const body = fields.current;
    if (!body || working) return;
    const input =
      issue && !profileBlocked
        ? issue.field === "displayName"
          ? titleInput.current
          : descriptionInput.current
        : null;
    const hintId = input?.getAttribute("aria-describedby");
    const target = hintId
      ? body.ownerDocument.getElementById(hintId)
      : status
        ? feedback.current
        : null;
    const reveal = (resized: boolean, preserveFocus = true) => {
      const { activeElement, body: documentBody } = body.ownerDocument;
      const active =
        activeElement === documentBody ? pointerAction.current : activeElement;
      if (
        preserveFocus &&
        active !== input &&
        active instanceof HTMLElement &&
        body.contains(active)
      ) {
        const actionStatus =
          active instanceof HTMLButtonElement
            ? active
                .closest("section")
                ?.querySelector<HTMLElement>('[role="status"]')
            : null;
        if (
          actionStatus ||
          active.matches("input:not([readonly]), textarea:not([readonly])")
        ) {
          if (resized) revealInForm(body, actionStatus ?? active, active);
          return;
        }
      }
      if (target) revealInForm(body, target, input ?? target);
    };
    reveal(false, !finishedWork);
    let bodyHeight = body.clientHeight;
    let bodyWidth = body.clientWidth;
    let targetHeight = target?.clientHeight;
    const resize = new ResizeObserver(() => {
      const height = body.clientHeight;
      const width = body.clientWidth;
      const feedbackHeight = target?.clientHeight;
      const resized = height !== bodyHeight || width !== bodyWidth;
      if (!resized && feedbackHeight === targetHeight) return;
      bodyHeight = height;
      bodyWidth = width;
      targetHeight = feedbackHeight;
      reveal(resized);
    });
    resize.observe(body);
    if (target) resize.observe(target);
    return () => resize.disconnect();
  }, [issue, profileBlocked, status, working]);

  function clearPointerAction() {
    pointerAction.current = null;
  }

  function finish() {
    dialog.current?.close();
    close();
    if (opener.isConnected) opener.focus({ preventScroll: true });
  }

  function dismiss() {
    if (teamActionWorking || working === "saving" || working === "checking")
      return;
    request.current?.abort();
    finish();
  }

  async function run(
    stage: NonNullable<typeof working>,
    task: (signal: AbortSignal) => Promise<void>,
  ) {
    if (!online || locked || request.current) return;
    const active = new AbortController();
    request.current = active;
    setWorking(stage);
    try {
      await task(active.signal);
    } catch (error) {
      if (active.signal.aborted) return;
      const failure = workspaceFailure(error, "network");
      if (failure === "unauthorized" || failure === "session")
        sessionIssue(failure);
      else if (failure === "forbidden") setUnavailable(true);
      else setMessage(text.failed);
    } finally {
      if (request.current === active) request.current = null;
      if (!active.signal.aborted) setWorking(null);
    }
  }

  async function readProfile(signal: AbortSignal) {
    const current = await account
      .readTeamProfile(teamId, signal)
      .catch((error: unknown) => {
        if (
          signal.aborted ||
          workspaceFailure(error, "network") !== "forbidden"
        )
          throw error;
        return null;
      });
    signal.throwIfAborted();
    if (!current) {
      setEditor(null);
      setPending(undefined);
      setIssue(undefined);
      setUnavailable(true);
    }
    return current;
  }

  function read() {
    return run("reading", async (signal) => {
      const current = await readProfile(signal);
      if (!current) return;
      setEditor({ initial: current, draft: current });
      setMessage("");
    });
  }

  const start = useEffectEvent(read);
  useEffect(() => {
    void start();
    return () => {
      const active = request.current;
      request.current = null;
      active?.abort();
    };
  }, []);

  async function refreshMenu(signal: AbortSignal) {
    try {
      const refreshed = await refresh(signal);
      signal.throwIfAborted();
      return refreshed;
    } catch (error) {
      const failure = workspaceFailure(error, "network");
      if (signal.aborted || failure === "session" || failure === "unauthorized")
        throw error;
      return false;
    }
  }

  async function publish(signal: AbortSignal, profile: Profile) {
    setEditor({ initial: profile, draft: profile });
    setPending({ kind: "refresh" });
    setMessage(text.refreshFailed);
    if (await refreshMenu(signal)) finish();
  }

  function resumeEditing() {
    setPending(undefined);
    setMessage(text.different);
  }

  function verify(check: Pending) {
    return run("checking", async (signal) => {
      if (check.kind === "refresh") {
        if (!(await refreshMenu(signal))) return;
        if (check.resumeEditing) resumeEditing();
        else finish();
        return;
      }
      const current = await readProfile(signal);
      if (!current) return;
      const conflict: TeamProfilePatch = {};
      const remaining: TeamProfilePatch = {};
      for (const field of ["displayName", "description"] as const) {
        const value = check.patch[field];
        if (value === undefined) continue;
        const matches =
          field === "description"
            ? sameDescription(value, current.description)
            : value === current.displayName;
        if (!matches) {
          conflict[field] = current[field];
          remaining[field] = value;
        }
      }
      if (!Object.keys(remaining).length) return publish(signal, current);
      setEditor({
        initial: current,
        draft: { ...current, ...remaining },
        conflict,
      });
      if (current.displayName !== menuName) {
        setPending({ kind: "refresh", resumeEditing: true });
        setMessage(text.checkRefreshFailed);
        if (!(await refreshMenu(signal))) return;
      }
      resumeEditing();
    });
  }

  function save(current: Editor) {
    const { displayName: typedName, description } = current.draft;
    const displayName =
      typedName === current.initial.displayName ? typedName : typedName.trim();
    const nameChanged = displayName !== current.initial.displayName;
    const descriptionChanged = !sameDescription(
      description,
      current.initial.description,
    );
    if (nameChanged && (!displayName || [...displayName].length > 64)) {
      setIssue({ field: "displayName" });
      return;
    }
    if (
      descriptionChanged &&
      new TextEncoder().encode(description).length > 255
    ) {
      setIssue({ field: "description" });
      return;
    }
    const patch: TeamProfilePatch = {
      ...(nameChanged && { displayName }),
      ...(descriptionChanged && { description }),
    };
    if (!Object.keys(patch).length) {
      finish();
      return;
    }
    return run("saving", async (signal) => {
      const result = await account.patchTeamProfile(teamId, patch, signal);
      signal.throwIfAborted();
      if (result.kind === "applied") await publish(signal, result.profile);
      else if (result.kind === "unconfirmed") {
        setPending({ kind: "verify", patch });
        setEditor({
          initial: current.initial,
          draft: { displayName, description },
        });
        setMessage(text.unconfirmed);
      } else if (result.kind === "unauthorized") sessionIssue("unauthorized");
      else if (result.refusal.status === 403) setUnavailable(true);
      else setMessage(text.refused);
    });
  }

  function change(field: Field, value: string) {
    if (!editor) return;
    if (issue?.field === field) setIssue(undefined);
    setEditor({ ...editor, draft: { ...editor.draft, [field]: value } });
  }

  function submit() {
    if (blocked) return;
    if (pending) void verify(pending);
    else if (editor) void save(editor);
    else void read();
  }

  const frozen =
    locked || !online || working !== null || Boolean(pending) || !editor;
  const canDismiss =
    !teamActionWorking && working !== "saving" && working !== "checking";
  const saveLabel = access ? text.saveDetails : text.save;
  const action = working
    ? text[working]
    : pending?.kind === "refresh"
      ? text.refresh
      : pending
        ? text.check
        : editor
          ? saveLabel
          : text.retry;
  const hint = (field: Field) =>
    issue?.field === field
      ? field === "displayName"
        ? text.nameInvalid
        : text.descriptionInvalid
      : editor?.conflict?.[field] === undefined
        ? null
        : text.current(editor.conflict[field]);
  const nameHint = hint("displayName");
  const descriptionHint = hint("description");
  return (
    <WindowDialog
      ref={dialog}
      presentation="screen"
      className="directory-join-dialog create-channel-dialog team-profile-dialog"
      data-team-icon={icon ? "true" : undefined}
      aria-labelledby={id}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <header>
        <h2 ref={heading} id={id} tabIndex={-1}>
          {text.title}
        </h2>
        <DialogCloseButton
          className="directory-join-close"
          label={text.close}
          disabled={!canDismiss}
          onClick={dismiss}
        />
      </header>
      <form
        noValidate
        onFocusCapture={clearPointerAction}
        onPointerDownCapture={clearPointerAction}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div ref={fields} className="create-channel-fields">
          {icon && (
            <TeamIconEditor
              {...icon}
              teamId={teamId}
              language={language}
              online={online}
              scrollArea={fields}
              pointerAction={pointerAction}
              blocked={frozen || rotationWorking || accessWorking}
              refresh={refresh}
              onWorking={setIconWorking}
              sessionIssue={sessionIssue}
            />
          )}
          <div>
            <label>
              {text.name}
              <input
                ref={titleInput}
                value={editor?.draft.displayName ?? ""}
                readOnly={frozen || rotationWorking || accessWorking}
                aria-invalid={issue?.field === "displayName" || undefined}
                aria-describedby={nameHint ? `${id}-name-hint` : undefined}
                onChange={(event) => change("displayName", event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing)
                    guardButtonActivation(event);
                }}
              />
            </label>
            {nameHint && (
              <span id={`${id}-name-hint`} className="create-channel-hint">
                {nameHint}
              </span>
            )}
          </div>
          <div>
            <label>
              {text.description}
              <textarea
                ref={descriptionInput}
                value={editor?.draft.description ?? ""}
                readOnly={frozen || rotationWorking || accessWorking}
                aria-invalid={issue?.field === "description" || undefined}
                aria-describedby={
                  descriptionHint ? `${id}-description-hint` : undefined
                }
                onChange={(event) => change("description", event.target.value)}
              />
            </label>
            {descriptionHint && (
              <span
                id={`${id}-description-hint`}
                className="create-channel-hint"
              >
                {descriptionHint}
              </span>
            )}
          </div>
          {!locked && inviteRotation && (
            <TeamInviteRotation
              key={linkRevision}
              {...inviteRotation}
              teamId={teamId}
              language={language}
              online={online}
              blocked={frozen || iconWorking || accessWorking}
              accessClosure={accessClosure}
              expectedLinks={access?.expectedLinks}
              scrollArea={fields}
              onObservedLink={(link) => {
                invitation.current = link;
                const verification = access?.verifications.get(teamId);
                if (verification && isClosingTeamAccess(verification))
                  verification.observedInvitations.add(link);
              }}
              onWorking={setRotationWorking}
              sessionIssue={sessionIssue}
            />
          )}
          {!locked && access && (
            <TeamAccessSettings
              {...access}
              teamId={teamId}
              language={language}
              online={online}
              blocked={frozen || iconWorking || rotationWorking}
              closingBlocked={
                inviteRotation?.verifications.has(teamId) === true
              }
              scrollArea={fields}
              onWorking={(working) => {
                setAccessWorking(working);
                setAccessClosure(
                  isClosingTeamAccess(access.verifications.get(teamId)),
                );
              }}
              observedInvitation={() => invitation.current}
              linkChanged={(verification, replacement) => {
                if (replacement) access.expectedLinks.set(teamId, replacement);
                const previous = replacement
                  ? [
                      ...verification.previousInvitations,
                      ...verification.observedInvitations,
                    ]
                  : verification.previousInvitations;
                for (const link of previous) {
                  if (link !== replacement)
                    invalidateTeamInvitation(
                      access.invalidatedLinks,
                      teamId,
                      link,
                    );
                }
                setLinkRevision((revision) => revision + 1);
              }}
              sessionIssue={sessionIssue}
            />
          )}
          <p ref={feedback} role="status" className="create-channel-status">
            <StableActionLabel
              labels={[
                text.offline,
                text.unavailable,
                text.failed,
                text.refused,
                text.unconfirmed,
                text.refreshFailed,
                text.checkRefreshFailed,
                text.different,
              ]}
            >
              {status}
            </StableActionLabel>
          </p>
        </div>
        <footer>
          <button type="button" disabled={!canDismiss} onClick={dismiss}>
            {text.cancel}
          </button>
          <button
            ref={submitButton}
            aria-disabled={blocked}
            aria-busy={Boolean(working) || undefined}
            onKeyDown={(event) => guardButtonActivation(event, blocked)}
            type="submit"
          >
            <StableActionLabel
              labels={[
                saveLabel,
                text.check,
                text.refresh,
                text.retry,
                text.reading,
                text.saving,
                text.checking,
              ]}
            >
              {action}
            </StableActionLabel>
          </button>
        </footer>
      </form>
    </WindowDialog>
  );
}
