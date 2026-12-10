import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { StableActionLabel } from "../controls/StableActionLabel.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { TeamAccessVerification } from "../entry/team-settings-verifications.ts";
import type {
  TeamAccessSettings as StoredAccess,
  TeamAccessDraft,
} from "../mattermost/team-access.ts";
import { revealInForm } from "./reveal-in-form.ts";
import { teamAccessSettingsCopy } from "./team-access-settings-copy.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";

export type TeamAccessAccount = Pick<
  WorkspaceConnection,
  "readTeamAccess" | "patchTeamAccess"
>;

type Editor = { original: StoredAccess; draft: TeamAccessDraft };

function sameAccess(left: TeamAccessDraft, right: TeamAccessDraft) {
  return (
    left.allowOpenInvite === right.allowOpenInvite &&
    left.allowedDomains === right.allowedDomains
  );
}

export function TeamAccessSettings({
  account,
  verifications,
  teamId,
  language,
  online,
  blocked,
  scrollArea,
  onWorking,
  linkChanged,
  sessionIssue,
}: {
  account: TeamAccessAccount;
  verifications: Map<string, TeamAccessVerification>;
  teamId: string;
  language: EntryLanguage;
  online: boolean;
  blocked: boolean;
  scrollArea: RefObject<HTMLDivElement | null>;
  onWorking: (working: boolean) => void;
  linkChanged: () => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const text = teamAccessSettingsCopy[language];
  const id = useId();
  const request = useRef<AbortController | null>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const domainInput = useRef<HTMLInputElement>(null);
  const domainHint = useRef<HTMLElement>(null);
  const [editor, setEditor] = useState<Editor>();
  const [pending, setPending] = useState(() => verifications.get(teamId));
  const [working, setWorking] = useState<"reading" | "saving">();
  const [message, setMessage] = useState(() => (pending ? text.unknown : ""));
  const [unavailable, setUnavailable] = useState(false);
  const [domainIssue, setDomainIssue] = useState<
    "domainsInvalid" | "domainsNotAllowed"
  >();
  const immutable = blocked || Boolean(working) || Boolean(pending) || !online;
  const draft = editor && {
    allowOpenInvite: editor.original.policyEnforced
      ? editor.original.allowOpenInvite
      : editor.draft.allowOpenInvite,
    allowedDomains:
      editor.draft.allowedDomains === editor.original.allowedDomains
        ? editor.original.allowedDomains
        : editor.draft.allowedDomains.trim(),
  };
  const disabled =
    !online ||
    blocked ||
    Boolean(working) ||
    unavailable ||
    Boolean(editor?.original.groupConstrained) ||
    Boolean(!pending && editor && draft && sameAccess(editor.original, draft));

  function refuse() {
    setUnavailable(true);
  }

  async function run(
    stage: NonNullable<typeof working>,
    execute: (signal: AbortSignal) => Promise<void | HTMLElement | null>,
    manual = true,
  ) {
    if (!online || request.current || (manual && disabled)) return;
    const active = new AbortController();
    request.current = active;
    setWorking(stage);
    if (manual) onWorking(true);
    const { signal } = active;
    let focus: void | HTMLElement | null = undefined;
    try {
      focus = await execute(signal);
    } catch (error) {
      if (signal.aborted) return;
      const failure = workspaceFailure(error, "network");
      if (failure === "session" || failure === "unauthorized")
        sessionIssue(failure);
      else if (failure === "forbidden") refuse();
      else setMessage(text.readFailed);
    } finally {
      if (request.current === active) request.current = null;
      if (!signal.aborted) {
        setWorking(undefined);
        if (manual) {
          onWorking(false);
          (focus ?? primary.current)?.focus({ preventScroll: true });
        }
      }
    }
  }

  async function read(signal: AbortSignal) {
    const current = await account.readTeamAccess(teamId, signal);
    signal.throwIfAborted();
    if (!current) {
      refuse();
      return;
    }
    const compared = pending && {
      allowOpenInvite: current.policyEnforced
        ? current.allowOpenInvite
        : pending.draft.allowOpenInvite,
      allowedDomains: pending.draft.allowedDomains,
    };
    const different = compared && !sameAccess(compared, current);
    if (
      (pending?.previouslyOpen ?? editor?.original.allowOpenInvite) &&
      !current.allowOpenInvite
    )
      linkChanged();
    setEditor({ original: current, draft: different ? compared : current });
    verifications.delete(teamId);
    setPending(undefined);
    setMessage(!pending ? "" : different ? text.different : text.saved);
  }

  const start = useEffectEvent(() => {
    if (!pending) void run("reading", read, false);
  });
  const release = useEffectEvent(() => onWorking(false));
  useEffect(() => {
    start();
    return () => {
      request.current?.abort();
      request.current = null;
      release();
    };
  }, []);
  useLayoutEffect(() => {
    const body = scrollArea.current;
    const field = domainInput.current;
    const hint = domainHint.current;
    if (domainIssue && !working && body && field && hint)
      revealInForm(body, hint, field);
  }, [domainIssue, scrollArea, working]);

  function activate() {
    if (disabled) return;
    if (pending || !editor || !draft) {
      void run("reading", read);
      return;
    }
    if (new TextEncoder().encode(draft.allowedDomains).length > 500) {
      setDomainIssue("domainsInvalid");
      domainInput.current?.focus({ preventScroll: true });
      return;
    }
    void run("saving", async (signal) => {
      const verification = {
        draft,
        previouslyOpen: editor.original.allowOpenInvite,
      };
      verifications.set(teamId, verification);
      const result = await account.patchTeamAccess(
        teamId,
        editor.original,
        draft,
        signal,
      );
      signal.throwIfAborted();
      if (result.kind !== "unconfirmed") verifications.delete(teamId);
      if (result.kind === "unauthorized") {
        sessionIssue("unauthorized");
      } else if (result.kind === "invalid-domains") {
        setDomainIssue("domainsNotAllowed");
        setMessage(text.notSaved);
        return domainInput.current;
      } else if (result.kind === "refused") {
        refuse();
      } else if (result.kind === "unconfirmed") {
        setPending(verification);
        setMessage(text.unknown);
      } else {
        if (editor.original.allowOpenInvite && !draft.allowOpenInvite)
          linkChanged();
        setEditor({ original: { ...editor.original, ...draft }, draft });
        setMessage(text.saved);
      }
    });
  }

  function edit(changes: Partial<TeamAccessDraft>) {
    if (changes.allowedDomains !== undefined) {
      setDomainIssue(undefined);
      setMessage("");
    } else if (!domainIssue) setMessage("");
    setEditor(
      (current) =>
        current && { ...current, draft: { ...current.draft, ...changes } },
    );
  }

  return (
    <section className="team-access-settings" aria-labelledby={id}>
      <h3 id={id}>{text.heading}</h3>
      {!unavailable &&
        editor &&
        (editor.original.groupConstrained ? (
          <p>{text.group}</p>
        ) : (
          <>
            {editor.original.policyEnforced ? (
              <p>{text.policy}</p>
            ) : (
              <>
                <label className="team-access-settings__checkbox">
                  <input
                    type="checkbox"
                    checked={editor.draft.allowOpenInvite}
                    disabled={immutable}
                    aria-describedby={
                      editor.original.allowOpenInvite ? `${id}-link` : undefined
                    }
                    onChange={(event) =>
                      edit({ allowOpenInvite: event.target.checked })
                    }
                  />
                  {text.open}
                </label>
                {editor.original.allowOpenInvite && (
                  <p id={`${id}-link`} hidden={editor.draft.allowOpenInvite}>
                    {text.linkWarning}
                  </p>
                )}
              </>
            )}
            <label>
              <span id={`${id}-domains-label`}>{text.domains}</span>
              <input
                ref={domainInput}
                dir="ltr"
                type="text"
                inputMode="email"
                autoCapitalize="off"
                spellCheck={false}
                placeholder="example.test, company.test"
                value={editor.draft.allowedDomains}
                readOnly={immutable}
                aria-invalid={Boolean(domainIssue) || undefined}
                aria-labelledby={`${id}-domains-label`}
                aria-describedby={`${id}-domains`}
                onChange={(event) =>
                  edit({ allowedDomains: event.target.value })
                }
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.nativeEvent.isComposing)
                    return;
                  event.preventDefault();
                  if (!event.repeat) activate();
                }}
              />
              <small ref={domainHint} id={`${id}-domains`}>
                {domainIssue ? text[domainIssue] : text.domainsHint}
              </small>
            </label>
          </>
        ))}
      <p className="team-access-settings__status" role="status">
        {unavailable
          ? text.denied
          : !online
            ? text.offline
            : working
              ? text[working]
              : message}
      </p>
      {!unavailable && !editor?.original.groupConstrained && (
        <button
          ref={primary}
          type="button"
          className="form-action"
          aria-disabled={disabled}
          aria-busy={Boolean(working) || undefined}
          onClick={activate}
          onKeyDown={(event) => guardButtonActivation(event, disabled)}
        >
          <StableActionLabel labels={[text.save, text.check, text.retry]}>
            {pending ? text.check : editor ? text.save : text.retry}
          </StableActionLabel>
        </button>
      )}
    </section>
  );
}
