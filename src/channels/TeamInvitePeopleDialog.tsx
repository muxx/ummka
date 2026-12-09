import {
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isAndroid, isMobile } from "../build-platform.ts";
import { observeAnchoredMenu } from "../controls/anchored-menu.ts";
import { guardButtonActivation } from "../controls/button-activation.ts";
import {
  DialogCloseButton,
  useDialogViewport,
  useModalDialog,
  WindowDialog,
} from "../controls/WindowDialog.tsx";
import { releaseAbortSignal } from "../device/abort-signal.ts";
import type { EntryLanguage } from "../entry/language.ts";
import {
  type NameFormat,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import {
  TeamCandidatePolicyUnavailable,
  teamMemberAdditionLimit,
} from "../mattermost/team-member-addition.ts";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import { initials } from "./profile-initials.ts";
import { SearchMark } from "./SearchMark.tsx";
import { teamInviteCopy } from "./TeamInviteLinkDialog.tsx";
import { pendingTeamInvites } from "./team-invite-additions.ts";
import { useChannelListControls } from "./use-channel-list-controls.tsx";
import { useChannelListPages } from "./use-channel-list-pages.ts";
import { useTeamInviteLink } from "./use-team-invite-link.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { workspaceFailure } from "./workspace-data.ts";
import "./context-panel.css";
import "./team-invite-people-dialog.css";

const invitePeopleCopy = {
  en: {
    add: "Add",
    check: "Check",
    search: "Find people",
    placeholder: "Name or @username",
    prompt: "Find people who aren’t in the team yet.",
    empty: "No matching people outside the team.",
    denied: "You don’t have permission to add people to this team.",
    policyUnavailable: "Use Mattermost Web to find people for this team.",
    offline: "Connect to the internet to find people.",
    loading: "Searching…",
    more: "Show more",
    sending: "Adding…",
    checking: "Checking…",
    checkFailed: "Couldn’t check membership. Try again.",
    selected: (count: number) => `Selected: ${count}`,
    added: (count: number) => `Added to the team: ${count}`,
    mixed: (added: number, failed: number) =>
      `Added: ${added}. Couldn’t add: ${failed}.`,
    unknown: (count: number) => `Unconfirmed: ${count}`,
    confirmedRow: "In the team",
    failedRow: "Couldn’t add",
    unknownRow: "Result unconfirmed",
    limit: `You can select up to ${teamMemberAdditionLimit} people.`,
  },
  ru: {
    add: "Добавить",
    check: "Проверить",
    search: "Поиск людей",
    placeholder: "Имя или @имя пользователя",
    prompt: "Найдите людей, которых нет в команде.",
    empty: "Нет подходящих людей вне команды.",
    denied: "У вас нет права добавлять людей в эту команду.",
    policyUnavailable: "Ищите людей для этой команды в веб-версии Mattermost.",
    offline: "Подключитесь к сети, чтобы найти людей.",
    loading: "Ищем…",
    more: "Показать ещё",
    sending: "Добавляем…",
    checking: "Проверяем…",
    checkFailed: "Не удалось проверить членство. Повторите проверку.",
    selected: (count: number) => `Выбрано: ${count}`,
    added: (count: number) => `Участников добавлено: ${count}`,
    mixed: (added: number, failed: number) =>
      `Добавлено: ${added}. Не удалось добавить: ${failed}.`,
    unknown: (count: number) => `Результат не подтверждён: ${count}`,
    confirmedRow: "В команде",
    failedRow: "Не удалось добавить",
    unknownRow: "Результат не подтверждён",
    limit: `Можно выбрать до ${teamMemberAdditionLimit} человек.`,
  },
};

type Profile = Awaited<
  ReturnType<WorkspaceConnection["searchTeamMemberCandidates"]>
>[number];
const candidateId = (profile: Profile) => profile.id;

type Connection = Pick<
  WorkspaceConnection,
  | "lifetime"
  | "readTeamInviteLink"
  | "searchTeamMemberCandidates"
  | "addTeamMembers"
  | "readTeamInviteMemberships"
>;

export function TeamInvitePeopleDialog({
  account,
  teamId,
  name,
  nameFormat,
  language,
  allowed,
  showLink,
  linkAllowed,
  online,
  opener,
  close,
  report,
  sessionIssue,
}: {
  account: Connection;
  teamId: string;
  name: string;
  nameFormat: NameFormat;
  language: EntryLanguage;
  allowed: boolean;
  showLink: boolean;
  linkAllowed: boolean;
  online: boolean;
  opener: HTMLButtonElement;
  close: () => void;
  report: (message: string, confirmed: boolean) => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const text = invitePeopleCopy[language];
  const linkText = teamInviteCopy[language];
  const id = useId();
  const teamLabel = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const checkButton = useRef<HTMLButtonElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const operation = useRef<AbortController | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(() => new Map<string, Profile>());
  const [outcomes, setOutcomes] = useState(
    () => new Map<string, "added" | "failed">(),
  );
  const [latestResult, setLatestResult] = useState({
    added: 0,
    failed: 0,
    revealPending: false,
  });
  const [submitted, setSubmitted] = useState(() => new Map<string, Profile>());
  const [working, setWorking] = useState<"add" | "check" | null>(null);
  const [policyUnavailable, setPolicyUnavailable] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const teamInvites = pendingTeamInvites(account.lifetime, teamId);
  const { pending } = teamInvites;
  const term = query.trim().replace(/^@/u, "").trim();
  const canAdd = allowed && !policyUnavailable;
  const notice = !canAdd
    ? policyUnavailable
      ? text.policyUnavailable
      : text.denied
    : !online
      ? text.offline
      : null;
  const link = useTeamInviteLink({
    account,
    teamId,
    allowed: showLink && linkAllowed,
    online,
    sessionIssue,
  });
  const reading = useChannelListPages({
    channelId: teamId,
    query: term,
    online: online && canAdd && Boolean(term),
    keepRowsOffline: true,
    owner: account,
    id: candidateId,
    async load(page, signal) {
      try {
        const rows = await account.searchTeamMemberCandidates(
          teamId,
          term,
          signal,
        );
        return { page, rows, next: null };
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof TeamCandidatePolicyUnavailable)) throw error;
        setPolicyUnavailable(true);
        return { page, rows: [], next: null };
      }
    },
    sessionIssue,
  });
  const controls = useChannelListControls({
    reading,
    scroll,
    heading,
    search,
    automatic: false,
    language,
    copy: text,
    online: online && canAdd && Boolean(term),
    empty: { title: text.empty },
  });
  useModalDialog(dialog, isMobile ? heading : search, { preventScroll: true });
  useDialogViewport(dialog);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node || isMobile) return;
    return observeAnchoredMenu(node, () => ({
      element: opener,
      align: "left",
    }));
  }, [opener]);
  useLayoutEffect(() => () => operation.current?.abort(), []);
  useLayoutEffect(() => {
    const pane = scroll.current;
    const summary = feedback.current;
    if (!isMobile || !latestResult.revealPending || !pane || !summary) return;
    const viewport = pane.getBoundingClientRect();
    const bounds = summary.getBoundingClientRect();
    if (bounds.top < viewport.top || bounds.bottom > viewport.bottom)
      pane.scrollTop += bounds.top - viewport.top;
  }, [latestResult]);

  const closeEndedAccount = useEffectEvent(() => finish());
  useLayoutEffect(() => {
    const lifetime = account.lifetime;
    if (lifetime.aborted) {
      closeEndedAccount();
      return;
    }
    const close = () => closeEndedAccount();
    lifetime.addEventListener("abort", close);
    return () => lifetime.removeEventListener("abort", close);
  }, [account.lifetime]);

  function dismiss() {
    operation.current?.abort();
    if (pending.size) report(text.unknown(pending.size), false);
    finish();
  }

  function finish() {
    link.cancel();
    dialog.current?.close();
    close();
    if (opener.isConnected) opener.focus({ preventScroll: true });
  }

  const busy = working !== null || !online;
  const addBlocked =
    busy || !canAdd || !selected.size || Boolean(teamInvites.write);
  const checkBlocked = busy || !pending.size;
  const showCheck =
    pending.size >
    (working === "add" ? (teamInvites.write?.recipients.size ?? 0) : 0);

  async function submit(checking: boolean) {
    if (
      (checking ? checkBlocked : addBlocked) ||
      operation.current ||
      account.lifetime.aborted
    )
      return;
    const recipients = new Map(checking ? pending : selected);
    if (!recipients.size) return;
    const controller = new AbortController();
    operation.current = controller;
    const signal = AbortSignal.any([controller.signal, account.lifetime]);
    setWorking(checking ? "check" : "add");
    setCheckFailed(false);
    const next = new Map(outcomes);
    const verified = new Map<string, "added" | "failed">();
    const remaining = new Map(selected);
    setSubmitted(new Map([...submitted, ...recipients]));
    // Record the write before dispatch so leaving the team cannot replay it.
    if (!checking) {
      for (const [userId, profile] of recipients) pending.set(userId, profile);
      remaining.clear();
    }
    try {
      if (checking) {
        const earlierWrite = teamInvites.write;
        const receipt = earlierWrite && (await earlierWrite.receipt);
        signal.throwIfAborted();
        if (receipt?.kind === "unauthorized") {
          sessionIssue("unauthorized");
          return;
        }
        const unresolved: string[] = [];
        for (const userId of recipients.keys()) {
          const result =
            receipt?.kind === "results"
              ? receipt.results.get(userId)
              : undefined;
          if (result?.kind === "added") verified.set(userId, "added");
          else if (
            result?.kind === "refused" ||
            (receipt?.kind === "refused" &&
              earlierWrite?.recipients.has(userId))
          )
            verified.set(userId, "failed");
          else unresolved.push(userId);
        }
        if (unresolved.length) {
          try {
            const observed = await account.readTeamInviteMemberships(
              teamId,
              unresolved,
              signal,
            );
            for (const userId of observed) verified.set(userId, "added");
          } catch (error) {
            signal.throwIfAborted();
            const issue = workspaceFailure(error, "network");
            if (issue === "session" || issue === "unauthorized") throw error;
            setCheckFailed(true);
          }
        }
        signal.throwIfAborted();
        if (teamInvites.write === earlierWrite) teamInvites.write = undefined;
      } else {
        const write = account.addTeamMembers(
          teamId,
          [...recipients.keys()],
          account.lifetime,
        );
        teamInvites.write = { recipients, receipt: write };
        const result = await write;
        signal.throwIfAborted();
        teamInvites.write = undefined;
        if (result.kind === "unauthorized") sessionIssue("unauthorized");
        if (result.kind === "results") {
          for (const [userId, outcome] of result.results) {
            if (outcome.kind === "unconfirmed") continue;
            verified.set(userId, outcome.kind === "added" ? "added" : "failed");
          }
        } else if (result.kind === "refused") {
          for (const userId of recipients.keys())
            verified.set(userId, "failed");
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      teamInvites.write = undefined;
      verified.clear();
      const issue = workspaceFailure(error, "network");
      if (issue === "session" || issue === "unauthorized") sessionIssue(issue);
    } finally {
      releaseAbortSignal(signal);
      if (operation.current === controller) operation.current = null;
      if (!signal.aborted) setWorking(null);
    }
    if (signal.aborted) return;
    const result = { added: 0, failed: 0 };
    for (const [userId, outcome] of verified) {
      pending.delete(userId);
      next.set(userId, outcome);
      result[outcome]++;
    }
    const added = [...next.values()].filter(
      (value) => value === "added",
    ).length;
    if (
      added &&
      !pending.size &&
      !remaining.size &&
      [...next.values()].every((value) => value === "added")
    ) {
      report(text.added(added), true);
      finish();
    } else {
      if (
        checking &&
        !pending.size &&
        document.activeElement === checkButton.current
      ) {
        const target = remaining.size ? addButton.current : heading.current;
        target?.focus({ preventScroll: true });
      }
      setOutcomes(next);
      setLatestResult({
        ...result,
        revealPending: !checking && verified.size < recipients.size,
      });
      setSelected(remaining);
    }
  }

  const rows = new Map([
    ...(canAdd && term
      ? reading.rows.map((profile) => [profile.id, profile] as const)
      : []),
    ...selected,
    ...submitted,
    ...pending,
  ]);
  const atLimit = selected.size >= teamMemberAdditionLimit;
  const countMessage = pending.size
    ? text.unknown(pending.size)
    : atLimit
      ? text.limit
      : selected.size
        ? text.selected(selected.size)
        : "";
  const receiptMessage = latestResult.failed
    ? text.mixed(latestResult.added, latestResult.failed)
    : latestResult.added
      ? `${text.added(latestResult.added)}.`
      : "";
  const messages = [
    receiptMessage,
    checkFailed ? text.checkFailed : "",
    countMessage,
  ].filter(Boolean);
  const primary = (
    <button
      ref={addButton}
      type="button"
      className="form-action invite-people-dialog__primary"
      data-tone="primary"
      aria-disabled={addBlocked}
      aria-busy={working === "add" || undefined}
      onKeyDown={(event) => guardButtonActivation(event, addBlocked)}
      onClick={() => void submit(false)}
    >
      {text.add}
    </button>
  );
  const status = (
    <div ref={feedback} className="invite-people-dialog__feedback">
      <p
        className="invite-people-dialog__status"
        role="status"
        aria-atomic="true"
      >
        {working
          ? working === "check"
            ? text.checking
            : text.sending
          : messages.map((message, index) => (
              <span key={message}>
                {index > 0 && " "}
                {message}
              </span>
            ))}
      </p>
      {showCheck && (
        <button
          ref={checkButton}
          type="button"
          className="form-action"
          aria-disabled={checkBlocked}
          aria-busy={working === "check" || undefined}
          onKeyDown={(event) => guardButtonActivation(event, checkBlocked)}
          onClick={() => void submit(true)}
        >
          {text.check}
        </button>
      )}
    </div>
  );
  return (
    <WindowDialog
      ref={dialog}
      className="modal-layout invite-people-dialog recipient-picker"
      presentation={isMobile ? "screen" : "popover"}
      aria-labelledby={id}
      aria-describedby={teamLabel}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onBackdropDismiss={dismiss}
    >
      <header className="invite-people-dialog__header">
        {isMobile &&
          (isAndroid ? (
            <DialogCloseButton
              className="channels-icon-action"
              label={linkText.close}
              onClick={dismiss}
            />
          ) : (
            <button type="button" className="form-action" onClick={dismiss}>
              {linkText.cancel}
            </button>
          ))}
        <h2 ref={heading} tabIndex={-1}>
          <span id={id}>{linkText.title}</span>
          <small id={teamLabel}>{name}</small>
        </h2>
        {isMobile ? (
          primary
        ) : (
          <DialogCloseButton
            className="channels-icon-action"
            label={linkText.close}
            onClick={dismiss}
          />
        )}
      </header>
      <div ref={scroll} className="modal-scroll invite-people-dialog__body">
        {showLink && (
          <div className="invite-people-dialog__link">
            <div>
              <strong>{linkText.link}</strong>
              {link.shown.kind === "ready" ? (
                <input
                  aria-label={linkText.link}
                  className="invite-people-dialog__link-address"
                  dir="ltr"
                  inputMode="none"
                  readOnly
                  spellCheck={false}
                  type="text"
                  value={link.shown.url}
                />
              ) : (
                <p role="status">{linkText[link.shown.kind]}</p>
              )}
              <p role="status" aria-atomic="true">
                {link.feedback && (
                  <span key={link.feedback.sequence}>
                    {linkText[link.feedback.kind]}
                  </span>
                )}
              </p>
            </div>
            <button
              type="button"
              className="form-action"
              aria-label={
                link.shown.kind === "failed"
                  ? linkText.retry
                  : linkText.copyLink
              }
              aria-disabled={!link.url && link.shown.kind !== "failed"}
              onKeyDown={(event) =>
                guardButtonActivation(
                  event,
                  !link.url && link.shown.kind !== "failed",
                )
              }
              onClick={() =>
                link.shown.kind === "failed"
                  ? link.retry()
                  : void link.copyLink()
              }
            >
              {link.shown.kind === "failed" ? linkText.retry : linkText.copy}
            </button>
          </div>
        )}
        <label className="recipient-picker__search">
          <SearchMark />
          <input
            ref={search}
            type="search"
            aria-label={text.search}
            placeholder={text.placeholder}
            value={query}
            readOnly={Boolean(working) || !canAdd}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        {isMobile && status}
        <div
          className="recipient-picker__results"
          aria-busy={controls.loading || undefined}
        >
          {canAdd && online && controls.headerStatus && (
            <div className="context-panel-header__status">
              {controls.headerStatus}
            </div>
          )}
          {canAdd && online && controls.top}
          {[...rows].map(([userId, profile]) => {
            const person = teammateName(profile, nameFormat);
            const outcome = outcomes.get(userId);
            return (
              <label
                key={userId}
                className="recipient-picker__row"
                data-channel-list-row={userId}
              >
                <input
                  type="checkbox"
                  checked={selected.has(userId) || pending.has(userId)}
                  disabled={
                    !canAdd ||
                    !online ||
                    Boolean(working) ||
                    pending.has(userId) ||
                    (atLimit && !selected.has(userId)) ||
                    outcome === "added"
                  }
                  onChange={(event) => {
                    const next = new Map(selected);
                    if (event.target.checked) next.set(userId, profile);
                    else next.delete(userId);
                    setSelected(next);
                  }}
                />
                <span className="recipient-picker__avatar" aria-hidden="true">
                  <ProfileAvatar profile={profile}>
                    {initials(person)}
                  </ProfileAvatar>
                </span>
                <span className="recipient-picker__person">
                  {person}
                  <small>@{profile.username}</small>
                  <small>
                    {pending.has(userId)
                      ? text.unknownRow
                      : outcome === "added"
                        ? text.confirmedRow
                        : outcome === "failed"
                          ? text.failedRow
                          : null}
                  </small>
                </span>
              </label>
            );
          })}
          <div role="status">
            {notice && <p className="invite-people-dialog__status">{notice}</p>}
          </div>
          {!notice &&
            (term
              ? controls.bottom
              : !rows.size && (
                  <p className="invite-people-dialog__status" role="status">
                    {text.prompt}
                  </p>
                ))}
        </div>
      </div>
      {!isMobile && (
        <footer className="recipient-picker__footer">
          {status}
          {primary}
        </footer>
      )}
    </WindowDialog>
  );
}
