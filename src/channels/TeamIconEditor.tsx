import {
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { hasDocumentPicker } from "../build-platform.ts";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { StableActionLabel } from "../controls/StableActionLabel.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { prepareAccountImage } from "../mattermost/account-image-sources.ts";
import type { VerifiedTeamIcon } from "../mattermost/joined-teams.ts";
import { revealInForm } from "./reveal-in-form.ts";
import { type TeamIconSource, TeamSidebarIcon } from "./TeamSidebarIcon.tsx";
import { teamIconEditorCopy } from "./team-icon-editor-copy.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

export type TeamIconEditorAccount = TeamIconSource["account"] &
  Pick<
    WorkspaceConnection,
    "readTeamIconVersion" | "chooseTeamIcon" | "removeTeamIcon"
  >;
type Action = "upload" | "removal";
type Verification = { action: Action; applied: boolean };

const verifications = new WeakMap<AbortSignal, Map<string, Verification>>();
let iconVerificationRevision = 0;

function rememberVerification(
  lifetime: AbortSignal,
  teamId: string,
  verification?: Verification,
) {
  if (lifetime.aborted) return;
  if (!verification) {
    verifications.get(lifetime)?.delete(teamId);
    return;
  }
  let teams = verifications.get(lifetime);
  if (!teams) {
    teams = new Map();
    verifications.set(lifetime, teams);
    lifetime.addEventListener("abort", () => verifications.delete(lifetime), {
      once: true,
    });
  }
  teams.set(teamId, verification);
}

export function TeamIconEditor({
  account,
  teamId,
  name,
  version,
  revision,
  language,
  online,
  scrollArea,
  pointerAction,
  blocked,
  refresh,
  onWorking,
  sessionIssue,
}: {
  account: TeamIconEditorAccount;
  teamId: string;
  name: string;
  version?: number;
  revision?: number;
  language: EntryLanguage;
  online: boolean;
  scrollArea: RefObject<HTMLDivElement | null>;
  pointerAction: RefObject<HTMLButtonElement | null>;
  blocked: boolean;
  refresh: (
    signal: AbortSignal,
    verifiedIcon: VerifiedTeamIcon,
  ) => Promise<boolean>;
  onWorking: (working: boolean) => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const text = teamIconEditorCopy[language];
  const heading = useId();
  const currentAction = useRef<AbortController | null>(null);
  const releaseImage = useRef<() => void>(undefined);
  const primary = useRef<HTMLButtonElement>(null);
  const remove = useRef<HTMLButtonElement>(null);
  const feedback = useRef<HTMLSpanElement>(null);
  const startedWithoutFocus = useRef(false);
  const [working, setWorking] = useState<Action | "checking">();
  const [pending, setPending] = useState(() =>
    verifications.get(account.lifetime)?.get(teamId),
  );
  const [status, setStatus] = useState("");
  const disabled = !online || blocked || working !== undefined;
  const message = working
    ? text[working]
    : status ||
      (pending
        ? pending.applied
          ? text.refreshFailed
          : text.unconfirmed
        : "");

  useEffect(
    () => () => {
      currentAction.current?.abort();
      releaseImage.current?.();
    },
    [],
  );

  useLayoutEffect(() => {
    const area = scrollArea.current;
    const hint = feedback.current;
    if (!area || !hint || !message || working) return;
    const { activeElement, body } = area.ownerDocument;
    const pointer = startedWithoutFocus.current && activeElement === body;
    const action = pointer
      ? (primary.current ?? remove.current)
      : activeElement;
    startedWithoutFocus.current = false;
    if (
      action instanceof HTMLButtonElement &&
      (action === primary.current || action === remove.current)
    ) {
      if (pointer) pointerAction.current = action;
      revealInForm(area, hint, action);
    }
  }, [message, pointerAction, scrollArea, working]);

  async function check(verification: Verification, signal: AbortSignal) {
    setStatus("");
    let prepared: Awaited<ReturnType<typeof prepareAccountImage>> | undefined;
    try {
      const latest = await account.readTeamIconVersion(teamId, signal);
      signal.throwIfAborted();
      if (latest === null) return;
      const verified = {
        version: latest,
        revision: ++iconVerificationRevision,
      };
      if (latest > 0) {
        prepared = await prepareAccountImage(
          account.imageSources,
          { kind: "team", id: teamId, ...verified },
          signal,
        ).catch((error: unknown) => {
          if (!signal.aborted) setStatus(text.imageUnavailable);
          throw error;
        });
      }
      if (!(await refresh(signal, verified))) return;
      signal.throwIfAborted();
      // Keep the decoded URL alive while the editor and menu acquire it.
      releaseImage.current?.();
      releaseImage.current = prepared?.release;
      prepared = undefined;
      rememberVerification(account.lifetime, teamId);
      setPending(undefined);
      setStatus(
        latest === 0
          ? verification.action === "removal"
            ? text.removed
            : text.noIcon
          : verification.applied && verification.action === "upload"
            ? text.updated
            : text.current,
      );
    } catch (error) {
      if (signal.aborted) return;
      const failure = workspaceFailure(error, "network");
      if (failure === "session" || failure === "unauthorized")
        sessionIssue(failure);
    } finally {
      prepared?.release();
    }
  }

  async function work(
    stage: Action | "checking",
    task: (signal: AbortSignal) => Promise<void>,
  ) {
    if (disabled || currentAction.current) return;
    const focusDocument = (primary.current ?? remove.current)?.ownerDocument;
    startedWithoutFocus.current = Boolean(
      focusDocument && focusDocument.activeElement === focusDocument.body,
    );
    const beganOnAction = Boolean(
      focusDocument?.activeElement &&
        (focusDocument.activeElement === primary.current ||
          focusDocument.activeElement === remove.current),
    );
    const owner = new AbortController();
    const { signal } = owner;
    currentAction.current = owner;
    setWorking(stage);
    onWorking(true);
    try {
      await task(signal);
    } catch (error) {
      if (signal.aborted) return;
      const failure = workspaceFailure(error, "network");
      if (failure === "session" || failure === "unauthorized")
        sessionIssue(failure);
      else setStatus(text.unavailable);
    } finally {
      if (currentAction.current === owner) currentAction.current = null;
      if (!signal.aborted) {
        setWorking(undefined);
        onWorking(false);
        const active = focusDocument?.activeElement;
        if (
          active &&
          (active === primary.current ||
            active === remove.current ||
            (beganOnAction && active === focusDocument?.body))
        )
          (primary.current ?? remove.current)?.focus({ preventScroll: true });
      }
    }
  }

  function write(action: Action) {
    return work(action, async (signal) => {
      const result =
        action === "upload"
          ? await account.chooseTeamIcon(teamId, signal)
          : await account.removeTeamIcon(teamId, signal);
      signal.throwIfAborted();
      switch (result.kind) {
        case "applied":
        case "unconfirmed": {
          const verification = { action, applied: result.kind === "applied" };
          rememberVerification(account.lifetime, teamId, verification);
          setPending(verification);
          setStatus("");
          if (verification.applied) await check(verification, signal);
          break;
        }
        case "unauthorized":
          sessionIssue("unauthorized");
          break;
        case "cancelled":
          break;
        default:
          setStatus(text[result.kind]);
      }
    });
  }

  return (
    <section className="team-icon-editor" aria-labelledby={heading}>
      <h3 id={heading}>{text.heading}</h3>
      <TeamSidebarIcon
        name={name}
        source={{
          account,
          id: teamId,
          lastTeamIconUpdate: version,
          online,
          revision,
        }}
      />
      <div className="team-icon-editor__controls">
        {(hasDocumentPicker || pending) && (
          <button
            ref={primary}
            className="form-action"
            type="button"
            aria-disabled={disabled}
            onKeyDown={(event) => guardButtonActivation(event, disabled)}
            onClick={() =>
              pending
                ? void work("checking", (signal) => check(pending, signal))
                : void write("upload")
            }
          >
            <StableActionLabel labels={[text.choose, text.check]}>
              {pending ? text.check : text.choose}
            </StableActionLabel>
          </button>
        )}
        <button
          ref={remove}
          className="form-action"
          type="button"
          disabled={disabled || !version || pending !== undefined}
          onKeyDown={(event) => guardButtonActivation(event)}
          onClick={() => void write("removal")}
        >
          {text.remove}
        </button>
      </div>
      <p className="team-icon-editor__status">
        <span ref={feedback} role="status">
          {message}
        </span>
      </p>
    </section>
  );
}
