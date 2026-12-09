import {
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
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
import { teamInviteEmail } from "../mattermost/team-email-invite.ts";
import {
  TeamCandidatePolicyUnavailable,
  teamMemberAdditionLimit,
} from "../mattermost/team-member-addition.ts";
import { ContextPanelHeader } from "./ContextPanelHeader.tsx";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import { initials } from "./profile-initials.ts";
import { SearchMark } from "./SearchMark.tsx";
import { teamInviteCopy } from "./TeamInviteLinkDialog.tsx";
import {
  accountTeamInvites,
  pendingTeamInvites,
} from "./team-invite-additions.ts";
import { teamInviteEmailCopy } from "./team-invite-email-copy.ts";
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
  | "inviteTeamEmails"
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
  emailAllowed,
  confirmedEmailPolicy,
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
  emailAllowed?: boolean;
  confirmedEmailPolicy?: object;
  online: boolean;
  opener: HTMLButtonElement;
  close: () => void;
  report: (message: string, confirmed: boolean) => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const text = invitePeopleCopy[language];
  const emailText = teamInviteEmailCopy[language];
  const linkText = teamInviteCopy[language];
  const id = useId();
  const teamLabel = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [pickedEmails, setPickedEmails] = useState(() => new Set<string>());
  const [mailResults, setMailResults] = useState(
    () => new Map<string, MailOutcome>(),
  );
  const accountInvites = accountTeamInvites(account.lifetime);
  const emailPolicy = confirmedEmailPolicy ?? accountInvites.emailPolicy;
  const { disabledEmailPolicy } = accountInvites;
  useLayoutEffect(() => {
    if (confirmedEmailPolicy) accountInvites.emailPolicy = confirmedEmailPolicy;
  }, [accountInvites, confirmedEmailPolicy]);
  const [confirmingResend, setConfirmingResend] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const checkButton = useRef<HTMLButtonElement>(null);
  const restoreCheckFocus = useRef(false);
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
  const emailDisabled =
    disabledEmailPolicy !== null && disabledEmailPolicy === emailPolicy;
  const canSend = emailAllowed === true && allowed && !emailDisabled;
  const [offeredEmail, setOfferedEmail] = useState(emailAllowed === true);
  if (emailAllowed === true && !offeredEmail) setOfferedEmail(true);
  useLayoutEffect(() => {
    if (canSend || working === "add" || !pickedEmails.size) return;
    setPickedEmails(new Set());
    if (confirmingResend) {
      setConfirmingResend(false);
      queueMicrotask(() => addButton.current?.focus({ preventScroll: true }));
    }
  }, [canSend, working, pickedEmails.size, confirmingResend]);
  const typedEmail = canSend ? teamInviteEmail(query) : null;
  const emails = new Set([
    ...(typedEmail ? [typedEmail] : []),
    ...mailResults.keys(),
    ...pickedEmails,
  ]);
  const acceptedMail = [...mailResults.values()].filter(
    (value) => value === "accepted",
  ).length;
  const failedMail = [...mailResults.values()].filter(
    (value) => value === "refused",
  ).length;
  const refusedResends = [...mailResults.values()].filter(
    (value) => value === "retryRefused",
  ).length;
  const unknownMail = mailResults.size - acceptedMail - failedMail;
  const mailMessage = mailResults.size
    ? emailText.outcome(acceptedMail, failedMail, unknownMail)
    : "";
  const resendMessage = refusedResends
    ? emailText.refusedResends(refusedResends)
    : "";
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
        setSelected(new Map());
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
    if (working === "add" && pickedEmails.size) return;
    operation.current?.abort();
    const mailFeedback = [
      working === "add" && (acceptedMail || failedMail)
        ? emailText.closeReceipt(acceptedMail, failedMail)
        : "",
      resendMessage,
      unknownMail ? emailText.outstanding(unknownMail) : "",
    ]
      .filter(Boolean)
      .join(" ");
    if (mailFeedback || pending.size)
      report(
        [
          pending.size
            ? `${text.unknown(pending.size)}${mailFeedback ? "." : ""}`
            : "",
          mailFeedback,
        ]
          .filter(Boolean)
          .join(" "),
        false,
      );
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
    busy ||
    (!selected.size && !pickedEmails.size) ||
    (selected.size > 0 && (!canAdd || Boolean(teamInvites.write))) ||
    (pickedEmails.size > 0 && !canSend);
  const checkBlocked = busy || !pending.size;
  const showCheck =
    pending.size >
    (working === "add" ? (teamInvites.write?.recipients.size ?? 0) : 0);
  useLayoutEffect(() => {
    if (showCheck || !restoreCheckFocus.current) return;
    restoreCheckFocus.current = false;
    const target = addBlocked ? heading.current : addButton.current;
    target?.focus({ preventScroll: true });
  }, [showCheck, addBlocked]);

  function invite() {
    if (addBlocked || operation.current) return;
    if (
      [...pickedEmails].some((email) => mayHaveSent(mailResults.get(email)))
    ) {
      setConfirmingResend(true);
      return;
    }
    void submit(false);
  }

  async function submit(checking: boolean) {
    if (
      (checking ? checkBlocked : addBlocked) ||
      operation.current ||
      account.lifetime.aborted
    )
      return;
    const recipients = new Map(checking ? pending : selected);
    const addresses = checking ? [] : [...pickedEmails];
    const deliver = addresses.length > 0;
    const controller = new AbortController();
    operation.current = controller;
    const signal = AbortSignal.any([controller.signal, account.lifetime]);
    setWorking(checking ? "check" : "add");
    setCheckFailed(false);
    setLatestResult({ added: 0, failed: 0, revealPending: false });
    const next = new Map(outcomes);
    const verified = new Map<string, "added" | "failed">();
    const remaining = new Map(selected);
    const nextMail = new Map(mailResults);
    function publishMembership() {
      const result = { added: 0, failed: 0 };
      for (const [userId, outcome] of verified) {
        pending.delete(userId);
        next.set(userId, outcome);
        result[outcome]++;
      }
      if (
        checking &&
        !pending.size &&
        document.activeElement === checkButton.current
      )
        restoreCheckFocus.current = true;
      setOutcomes(next);
      setLatestResult({
        ...result,
        revealPending: !checking && verified.size < recipients.size,
      });
      if (!checking) setSelected(remaining);
    }
    function recordMail(email: string, outcome: MailOutcome) {
      const prior = mailResults.get(email);
      nextMail.set(
        email,
        outcome === "refused" && mayHaveSent(prior) ? "retryRefused" : outcome,
      );
    }
    function watchSession<Receipt extends { kind: string }>(
      request: Promise<Receipt>,
      requestSignal: AbortSignal,
    ) {
      return request.then(
        (receipt) => {
          if (receipt.kind === "unauthorized" && !account.lifetime.aborted)
            sessionIssue("unauthorized");
          return receipt;
        },
        (error: unknown) => {
          if (!requestSignal.aborted) {
            const issue = workspaceFailure(error, "network");
            if (issue === "session" || issue === "unauthorized")
              sessionIssue(issue);
          }
          throw error;
        },
      );
    }
    for (const address of addresses) nextMail.set(address, "unconfirmed");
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
        const write = recipients.size
          ? watchSession(
              account.addTeamMembers(
                teamId,
                [...recipients.keys()],
                account.lifetime,
              ),
              account.lifetime,
            )
          : undefined;
        if (write) teamInvites.write = { recipients, receipt: write };
        const membership = write
          ?.then((result) => {
            if (signal.aborted) return;
            if (result.kind === "results") {
              for (const [userId, outcome] of result.results) {
                if (outcome.kind === "unconfirmed") continue;
                verified.set(
                  userId,
                  outcome.kind === "added" ? "added" : "failed",
                );
              }
            } else if (result.kind === "refused") {
              for (const userId of recipients.keys())
                verified.set(userId, "failed");
            }
          })
          .finally(() => {
            if (signal.aborted) return;
            if (teamInvites.write?.receipt === write)
              teamInvites.write = undefined;
            publishMembership();
          });
        const sendEmail = deliver
          ? watchSession(
              account.inviteTeamEmails(teamId, addresses, signal),
              signal,
            )
              .then((result) => {
                if (
                  result.kind === "disabled" &&
                  !account.lifetime.aborted &&
                  accountInvites.emailPolicy === emailPolicy
                )
                  accountInvites.disabledEmailPolicy = emailPolicy;
                if (result.kind === "results") {
                  for (const [email, outcome] of result.results)
                    recordMail(email, outcome);
                } else if (
                  result.kind === "refused" ||
                  result.kind === "disabled" ||
                  result.kind === "unauthorized"
                ) {
                  for (const email of addresses) recordMail(email, "refused");
                }
              })
              .finally(() => {
                if (signal.aborted) return;
                setPickedEmails(new Set());
                setMailResults(new Map(nextMail));
              })
          : undefined;
        await Promise.allSettled([membership, sendEmail]);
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
    if (checking) publishMembership();
    const added = [...next.values()].filter(
      (value) => value === "added",
    ).length;
    const accepted = [...nextMail.values()].filter(
      (value) => value === "accepted",
    ).length;
    if (
      (added || accepted) &&
      !pending.size &&
      !remaining.size &&
      (!pickedEmails.size || deliver) &&
      accepted === nextMail.size &&
      [...next.values()].every((value) => value === "added")
    ) {
      report(
        accepted ? emailText.completed(added, accepted) : text.added(added),
        true,
      );
      finish();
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
  const pickedCount = selected.size + pickedEmails.size;
  const atLimit = pickedCount >= teamMemberAdditionLimit;
  const countMessage = pending.size
    ? text.unknown(pending.size)
    : atLimit
      ? text.limit
      : pickedCount
        ? text.selected(pickedCount)
        : "";
  const receiptMessage = latestResult.failed
    ? text.mixed(latestResult.added, latestResult.failed)
    : latestResult.added
      ? `${text.added(latestResult.added)}.`
      : "";
  const disabledMessage =
    (emailAllowed === true && emailDisabled) ||
    (emailAllowed === false && offeredEmail)
      ? emailText.disabled
      : "";
  const progress =
    working === "check"
      ? text.checking
      : pickedEmails.size
        ? emailText.sending
        : text.sending;
  const sendingMail = working === "add" && pickedEmails.size > 0;
  const messages = [
    working ? progress : "",
    receiptMessage,
    disabledMessage,
    sendingMail ? "" : mailMessage,
    sendingMail ? "" : resendMessage,
    !working && checkFailed ? text.checkFailed : "",
    !working || latestResult.revealPending ? countMessage : "",
  ].filter(Boolean);
  function pickEmail(email: string, selected: boolean) {
    const next = new Set(pickedEmails);
    if (selected) next.add(email);
    else next.delete(email);
    setPickedEmails(next);
  }
  function closeResend() {
    setConfirmingResend(false);
    queueMicrotask(() => addButton.current?.focus({ preventScroll: true }));
  }
  const primary = (
    <button
      ref={addButton}
      type="button"
      className="form-action invite-people-dialog__primary"
      data-tone="primary"
      aria-disabled={addBlocked}
      aria-busy={working === "add" || undefined}
      onKeyDown={(event) => guardButtonActivation(event, addBlocked)}
      onClick={invite}
    >
      <span className="invite-people-dialog__primary-label">
        <span aria-hidden={canSend || undefined}>{text.add}</span>
        <span aria-hidden={!canSend || undefined}>{emailText.invite}</span>
      </span>
    </button>
  );
  const status = (
    <div ref={feedback} className="invite-people-dialog__feedback">
      <p
        className="invite-people-dialog__status"
        role="status"
        aria-atomic="true"
      >
        {messages.map((message, index) => (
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
  const picker = (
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
            placeholder={canSend ? emailText.placeholder : text.placeholder}
            autoCapitalize={canSend ? "none" : undefined}
            autoComplete={canSend ? "off" : undefined}
            spellCheck={canSend ? false : undefined}
            value={query}
            readOnly={Boolean(working) || (!canAdd && !canSend)}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key !== "Enter" ||
                event.nativeEvent.isComposing ||
                event.repeat ||
                !typedEmail ||
                !online ||
                working
              )
                return;
              if (
                (atLimit && !pickedEmails.has(typedEmail)) ||
                mailResults.get(typedEmail) === "accepted"
              )
                return;
              event.preventDefault();
              pickEmail(typedEmail, true);
              setQuery("");
            }}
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
          {[...emails].map((email) => {
            const outcome = mailResults.get(email);
            const picked = pickedEmails.has(email);
            return (
              <label key={email} className="recipient-picker__row">
                <input
                  type="checkbox"
                  checked={picked}
                  disabled={
                    Boolean(working) ||
                    !online ||
                    outcome === "accepted" ||
                    (!picked && (!canSend || atLimit))
                  }
                  onChange={(event) => pickEmail(email, event.target.checked)}
                />
                <span className="recipient-picker__avatar" aria-hidden="true">
                  ✉
                </span>
                <span className="recipient-picker__person">
                  <bdi>{email}</bdi>
                  <small>{emailText.email}</small>
                  {outcome && <small>{emailText[outcome]}</small>}
                </span>
              </label>
            );
          })}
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
              : !rows.size &&
                !emails.size && (
                  <p className="invite-people-dialog__status" role="status">
                    {canSend ? emailText.prompt : text.prompt}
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
  if (!confirmingResend) return picker;
  return (
    <>
      {picker}
      <TeamInviteEmailConfirmation
        text={emailText}
        close={closeResend}
        confirm={() => {
          closeResend();
          void submit(false);
        }}
      />
    </>
  );
}

type MailOutcome = "accepted" | "refused" | "unconfirmed" | "retryRefused";

function mayHaveSent(outcome: MailOutcome | undefined) {
  return outcome === "unconfirmed" || outcome === "retryRefused";
}

function TeamInviteEmailConfirmation({
  text,
  close,
  confirm,
}: {
  text: (typeof teamInviteEmailCopy)[EntryLanguage];
  close: () => void;
  confirm: () => void;
}) {
  const title = useId();
  const warning = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useModalDialog(dialog, cancel);
  return createPortal(
    <WindowDialog
      ref={dialog}
      presentation="alert"
      className="own-post-dialog"
      aria-labelledby={title}
      aria-describedby={warning}
      onKeyDown={(event) => {
        if (event.target instanceof HTMLButtonElement)
          guardButtonActivation(event);
      }}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onBackdropDismiss={close}
    >
      <ContextPanelHeader id={title} title={text.resendTitle} dialog />
      <div className="own-post-dialog__body">
        <p id={warning} className="own-post-dialog__note">
          {text.resendNote}
        </p>
      </div>
      <div className="own-post-dialog__footer">
        <button ref={cancel} type="button" onClick={close}>
          {text.decline}
        </button>
        <button type="button" onClick={confirm}>
          {text.resend}
        </button>
      </div>
    </WindowDialog>,
    document.body,
  );
}
