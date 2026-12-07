import { useEffect, useId, useRef, useState } from "react";
import { PanelRetry, PanelState } from "../channels/PanelState.tsx";
import { workspaceFailure } from "../channels/workspace-data.ts";
import { useFocusOnRemoval } from "../controls/use-focus-on-removal";
import type { OwnAccountSecurity } from "../mattermost/own-account-security.ts";
import type { TeamWorkspace } from "./AccountTeamWindow.tsx";
import {
  accountSecurityCopy,
  signInProvider,
} from "./account-security-copy.ts";
import type { EntryLanguage } from "./language.ts";
import "./account-security.css";

type Read = {
  connection: unknown;
  attempt: number;
  failed?: boolean;
  value: OwnAccountSecurity | null;
};
type Copy = (typeof accountSecurityCopy)[EntryLanguage];
type Row = {
  key: string;
  label: string;
  help: string;
  action?: { label: string; url: string };
};

/**
 * The «Sign-in and security» section of Settings. Mattermost serves these forms
 * only inside the WebApp, so each row names the account's current state and,
 * when the owner passes `openInBrowser`, opens the matching server page.
 * Upstream: mattermost v12.1.0 user_settings/security/user_settings_security.tsx.
 */
export function AccountSecuritySettings({
  workspace,
  language,
  beforeRetry,
  confirmed,
  openInBrowser,
}: {
  workspace: Pick<
    TeamWorkspace,
    "connection" | "online" | "serverUrl" | "sessionIssue"
  >;
  language: EntryLanguage;
  beforeRetry?: () => void;
  confirmed?: WeakMap<object, OwnAccountSecurity>;
  openInBrowser?: (url: string) => void;
}) {
  const { connection, online, serverUrl, sessionIssue } = workspace;
  const text = accountSecurityCopy[language];
  const noteId = useId();
  const browserButton = useRef<HTMLButtonElement>(null);
  const actionRef = useFocusOnRemoval(browserButton);
  const browserHandoff = useRef<typeof connection | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<Read>();
  // Details belong to one signed connection. Another login reads its own.
  const current = read?.connection === connection ? read : undefined;
  const value = current ? current.value : confirmed?.get(connection);
  const settled = current?.attempt === attempt;
  useEffect(() => {
    function resume() {
      if (
        browserHandoff.current !== connection ||
        document.visibilityState === "hidden"
      )
        return;
      browserHandoff.current = null;
      setAttempt((n) => n + 1);
    }
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [connection]);
  function visit(url: string) {
    if (!online || !openInBrowser) return;
    browserHandoff.current = connection;
    openInBrowser(url);
  }
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    const { signal } = controller;
    connection.readOwnAccountSecurity(signal).then(
      (next) => {
        if (!signal.aborted) {
          confirmed?.set(connection, next);
          setRead({ connection, attempt, value: next });
        }
      },
      (cause: unknown) => {
        if (signal.aborted) return;
        const issue = workspaceFailure(cause, "network");
        const denied =
          issue === "session" ||
          issue === "unauthorized" ||
          issue === "forbidden";
        if (denied) confirmed?.delete(connection);
        setRead((known) => ({
          connection,
          attempt,
          failed: true,
          value: denied
            ? null
            : known?.connection === connection
              ? known.value
              : (confirmed?.get(connection) ?? null),
        }));
        if (issue === "session" || issue === "unauthorized")
          sessionIssue(issue);
      },
    );
    return () => controller.abort();
  }, [connection, confirmed, online, attempt, sessionIssue]);

  const host = serverUrl.slice(serverUrl.indexOf("://") + 3);
  const readError = (
    <PanelState
      variant="error"
      role="alert"
      message={text.failed}
      action={
        <PanelRetry
          onClick={() => {
            beforeRetry?.();
            setAttempt((next) => next + 1);
          }}
        >
          {text.retry}
        </PanelRetry>
      }
    />
  );
  if (!value) {
    if (!online)
      return (
        <PanelState variant="offline" role="status" message={text.offline} />
      );
    if (!settled)
      return (
        <PanelState variant="pending" role="status" message={text.loading} />
      );
    return readError;
  }
  const root = `${serverUrl}/`;
  const actions = openInBrowser !== undefined;
  const groups = securityGroups(value, text, language, root);
  return (
    <div className="account-security">
      {online && current?.failed && settled && readError}
      {!online && (
        <p className="account-security__offline" role="status">
          {text.offlineActions}
        </p>
      )}
      {groups.map(({ key, title, rows }, index) => (
        <section
          key={key}
          className="account-security__group"
          aria-labelledby={`${noteId}-${key}`}
        >
          <h4 className="account-security__title" id={`${noteId}-${key}`}>
            {title}
          </h4>
          {index === 0 && (
            <p className="account-security__note" id={noteId}>
              {text.changeOn(host)}
              {actions && (
                <>
                  {" "}
                  <button
                    type="button"
                    className="account-security__action"
                    ref={browserButton}
                    aria-label={text.openWeb}
                    aria-description={text.inBrowser}
                    aria-disabled={!online || undefined}
                    onClick={() => {
                      visit(root);
                    }}
                  >
                    {text.openWeb}
                    <ExternalMark />
                  </button>
                </>
              )}
            </p>
          )}
          {rows.map((row) => (
            <div
              key={row.key}
              className="account-security__row"
              data-setting={row.key}
            >
              <div className="account-security__text">
                <span className="account-security__label">{row.label}</span>
                <small className="account-security__help">{row.help}</small>
              </div>
              {actions && row.action && (
                <button
                  type="button"
                  className="account-security__action"
                  ref={actionRef}
                  aria-label={`${row.action.label}: ${row.label}`}
                  aria-description={text.inBrowser}
                  aria-disabled={!online || undefined}
                  data-tooltip={text.inBrowser}
                  onClick={() => {
                    if (row.action) visit(row.action.url);
                  }}
                >
                  {row.action.label}
                  <ExternalMark />
                </button>
              )}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

function securityGroups(
  value: OwnAccountSecurity,
  text: Copy,
  language: EntryLanguage,
  root: string,
) {
  const provider = signInProvider(value.signIn);
  const email = value.signIn === "email";
  const signIn: Row[] = [
    {
      key: "password",
      label: text.password,
      help: email
        ? [
            text.emailPassword,
            value.passwordChangedAt &&
              text.changed(
                new Intl.DateTimeFormat(language, {
                  dateStyle: "medium",
                }).format(value.passwordChangedAt),
              ),
          ]
            .filter(Boolean)
            .join(". ")
        : value.signIn === "magic_link"
          ? text.magicLink
          : provider
            ? text.providerPassword(provider)
            : text.externalPassword,
    },
  ];
  if (value.mfa)
    signIn.push({
      key: "mfa",
      label: text.mfa,
      help: [
        value.mfa.active ? text.mfaOn : text.mfaOff,
        value.mfa.required && text.mfaRequired,
      ]
        .filter(Boolean)
        .join(". "),
      // The WebApp sends a new setup to its standalone page (mfa_section.tsx).
      action: value.mfa.active
        ? undefined
        : { label: text.setUp, url: `${root}mfa/setup` },
    });
  if (value.signInTransfer)
    signIn.push({
      key: "sign-in-method",
      label: text.method,
      help: email
        ? text.currentEmail
        : value.signIn === "magic_link"
          ? text.currentMagicLink
          : provider
            ? text.current(provider)
            : text.currentExternal,
    });
  signIn.push(
    {
      key: "access-history",
      label: text.history,
      help: text.historyHelp,
    },
    {
      key: "sessions",
      label: text.sessions,
      help: text.sessionsHelp,
    },
  );
  const integrations: Row[] = [];
  if (value.accessTokens)
    integrations.push({
      key: "access-tokens",
      label: text.tokens,
      help: text.tokensHelp,
    });
  if (value.oauthApps)
    integrations.push({
      key: "oauth-apps",
      label: text.oauth,
      help: text.oauthHelp,
    });
  const account: Row[] = [];
  if (value.deactivation)
    account.push({
      key: "deactivate",
      label: text.deactivate,
      help: text.deactivateHelp,
    });
  if (value.deleteAccountLink)
    account.push({
      key: "delete",
      label: text.delete,
      help: text.deleteHelp(new URL(value.deleteAccountLink).host),
      action: { label: text.go, url: value.deleteAccountLink },
    });
  return [
    { key: "sign-in", title: text.signIn, rows: signIn },
    { key: "integrations", title: text.integrations, rows: integrations },
    { key: "account", title: text.account, rows: account },
  ].filter(({ rows }) => rows.length);
}

function ExternalMark() {
  return (
    <svg
      aria-hidden="true"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 6h-6a2 2 0 0 0 -2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-6 M11 13l9 -9 M15 4h5v5" />
    </svg>
  );
}
