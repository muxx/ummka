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
import type { TeamProfilePatch } from "../mattermost/team-profile.ts";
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
  | { kind: "verify"; patch: TeamProfilePatch; refreshName?: true }
  | { kind: "refresh" };

export function TeamProfileDialog({
  account,
  teamId,
  allowed,
  online,
  language,
  opener,
  refresh,
  close,
  sessionIssue,
}: {
  account: Account;
  teamId: string;
  allowed: boolean;
  online: boolean;
  language: EntryLanguage;
  opener: HTMLButtonElement;
  refresh: (signal: AbortSignal) => Promise<boolean>;
  close: () => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const text = teamProfileDialogCopy[language];
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const descriptionInput = useRef<HTMLTextAreaElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [working, setWorking] = useState<
    "reading" | "saving" | "checking" | null
  >(null);
  const [pending, setPending] = useState<Pending>();
  const [message, setMessage] = useState("");
  const [issue, setIssue] = useState<Field>();
  const [unavailable, setUnavailable] = useState(false);
  const locked = !allowed || unavailable;
  const blocked = locked || !online || working !== null;

  useModalDialog(dialog, heading, { preventScroll: true });
  useDialogViewport(dialog);
  const hasEditor = editor !== null;
  useLayoutEffect(() => {
    if (hasEditor && !isMobile)
      titleInput.current?.focus({ preventScroll: true });
  }, [hasEditor]);
  useLayoutEffect(() => {
    if (pending) submitButton.current?.focus({ preventScroll: true });
  }, [pending]);

  function finish() {
    dialog.current?.close();
    close();
    if (opener.isConnected) opener.focus({ preventScroll: true });
  }

  function dismiss() {
    if (working === "saving" || working === "checking") return;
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

  async function publish(signal: AbortSignal) {
    setPending({ kind: "refresh" });
    setMessage(text.refreshFailed);
    try {
      const refreshed = await refresh(signal);
      signal.throwIfAborted();
      if (refreshed) finish();
    } catch (error) {
      const failure = workspaceFailure(error, "network");
      if (signal.aborted || failure === "session" || failure === "unauthorized")
        throw error;
    }
  }

  function verify(check: Pending) {
    return run("checking", async (signal) => {
      if (check.kind === "verify") {
        const current = await readProfile(signal);
        if (!current) return;
        const conflict: TeamProfilePatch = {};
        const remaining: TeamProfilePatch = {};
        for (const field of ["displayName", "description"] as const) {
          const value = check.patch[field];
          if (value !== undefined && value !== current[field]) {
            conflict[field] = current[field];
            remaining[field] = value;
          }
        }
        if (Object.keys(remaining).length) {
          if (
            check.refreshName ||
            check.patch.displayName === current.displayName
          ) {
            setPending({ kind: "verify", patch: remaining, refreshName: true });
            setMessage(text.checkRefreshFailed);
            const refreshed = await refresh(signal);
            signal.throwIfAborted();
            if (!refreshed) return;
          }
          setEditor({
            initial: current,
            draft: { ...current, ...remaining },
            conflict,
          });
          setPending(undefined);
          setMessage(text.different);
          return;
        }
      }
      await publish(signal);
    });
  }

  function save(current: Editor) {
    const { displayName: typedName, description } = current.draft;
    const displayName =
      typedName === current.initial.displayName ? typedName : typedName.trim();
    const nameChanged = displayName !== current.initial.displayName;
    const descriptionChanged = description !== current.initial.description;
    if (nameChanged && (!displayName || [...displayName].length > 64)) {
      setIssue("displayName");
      titleInput.current?.focus({ preventScroll: true });
      return;
    }
    if (
      descriptionChanged &&
      new TextEncoder().encode(description).length > 255
    ) {
      setIssue("description");
      descriptionInput.current?.focus({ preventScroll: true });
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
      if (result.kind === "applied") await publish(signal);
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
    if (issue === field) setIssue(undefined);
    setEditor({ ...editor, draft: { ...editor.draft, [field]: value } });
  }

  function submit() {
    if (blocked) return;
    if (pending) void verify(pending);
    else if (editor) void save(editor);
    else void read();
  }

  const frozen = blocked || Boolean(pending) || !editor;
  const canDismiss = working !== "saving" && working !== "checking";
  const status = locked
    ? text.unavailable
    : working
      ? text[working]
      : !online
        ? text.offline
        : message;
  const action =
    pending?.kind === "refresh"
      ? text.refresh
      : pending
        ? text.check
        : editor
          ? text.save
          : text.retry;
  const hint = (field: Field) =>
    issue === field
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
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="create-channel-fields">
          <div>
            <label>
              {text.name}
              <input
                ref={titleInput}
                value={editor?.draft.displayName ?? ""}
                readOnly={frozen}
                aria-invalid={issue === "displayName" || undefined}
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
                readOnly={frozen}
                aria-invalid={issue === "description" || undefined}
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
          <p role="status" className="create-channel-status">
            <StableActionLabel
              labels={[
                text.reading,
                text.saving,
                text.checking,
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
              labels={[text.save, text.check, text.refresh, text.retry]}
            >
              {action}
            </StableActionLabel>
          </button>
        </footer>
      </form>
    </WindowDialog>
  );
}
