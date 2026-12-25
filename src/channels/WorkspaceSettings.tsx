import {
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { version } from "../../package.json";
import AppearanceEditor, {
  revealPaletteActions,
} from "../appearance/AppearanceEditor";
import { AppearanceMark } from "../appearance/AppearanceMark";
import { windowAppearance } from "../appearance/window";
import { isMobile, usesCommandKey } from "../build-platform";
import { prefersActionSheet, WindowDialog } from "../controls/WindowDialog";
import { WindowSelect } from "../controls/WindowSelect";
import { DesktopStatusSettings } from "../desktop/DesktopStatus";
import { zoomLabels } from "../desktop/DesktopZoom";
import { saveDeviceSpelling, useDeviceSpelling } from "../device/spelling";
import { AccountSecuritySettings } from "../entry/AccountSecuritySettings";
import type { TeamWorkspace } from "../entry/AccountTeamWindow";
import { AccountDisplayLanguage } from "../entry/account-display-language.ts";
import type { EntryLanguage } from "../entry/language";
import type { AccountTimezone } from "../mattermost/account-display-timezone.ts";
import { openExternalPostLink } from "../mattermost/external-post-link";
import type { OwnAccountSecurity } from "../mattermost/own-account-security";
import { conversationLimits } from "../mattermost/sidebar-display-settings";
import type {
  ServerPolicy,
  WorkspacePreferences,
} from "../mattermost/workspace-preferences";
import {
  type SaveUpdateDrafts,
  UpdateSettings,
  useInstallingUpdate,
} from "../updates/AppUpdates";
import { AccountNotificationSettings } from "./AccountNotificationSettings";
import {
  type AccountPreferenceContext,
  AccountPreferenceSettings,
  accountPreferenceNames,
  savingPreference,
} from "./AccountPreferenceSettings";
import { preserveComposerSelection } from "./composer-selection.ts";
import { SidebarActionIcon } from "./SidebarActionMenu";
import {
  changeConversationLimit,
  type SidebarCommandContext,
} from "./SidebarCommands";
import { isShortcutHelp } from "./shortcut-key.ts";
import {
  useInlineAccountFeedback,
  workspaceFeedbackDuration,
} from "./WorkspaceFeedback";
import "./workspace-settings.css";

type PreferenceResult = {
  key: string;
  expires: number;
  saved: boolean;
};

const sectionIcons = {
  notifications: "bell",
  appearance: "palette",
  display: "eye",
  sidebar: "sidebar",
  messages: "send",
  security: "lock",
  shortcuts: "keyboard",
  app: "desktop",
} as const;
const sections = (
  Object.keys(sectionIcons) as (keyof typeof sectionIcons)[]
).filter(
  (section) => !isMobile || (section !== "shortcuts" && section !== "messages"),
);
type Section = (typeof sections)[number];
const labels = {
  ru: {
    title: "Настройки",
    notifications: "Уведомления",
    appearance: "Оформление",
    display: "Отображение",
    messages: "Сообщения",
    security: "Вход и безопасность",
    shortcuts: "Сочетания клавиш",
    sidebar: "Боковая панель",
    app: "Приложение",
    close: "Закрыть",
    back: "Назад",
    limit: "Личных бесед в списке",
    unavailable: "Для изменения настройки требуется подключение к серверу.",
  },
  en: {
    title: "Settings",
    notifications: "Notifications",
    appearance: "Appearance",
    display: "Display",
    messages: "Messages",
    security: "Sign-in and security",
    shortcuts: "Keyboard shortcuts",
    sidebar: "Sidebar",
    app: "Application",
    close: "Close",
    back: "Back",
    limit: "Direct messages to show",
    unavailable: "Connect to the server to change this setting.",
  },
};

export default function WorkspaceSettings({
  language,
  compact: compactWindow,
  showShortcuts,
  composerKeys,
  returnFocus,
  opener,
  server,
  close,
  sidebar,
  preferenceContext,
  saveDrafts,
  preferences,
  workspace,
  cachedTimezone,
}: {
  language: EntryLanguage;
  compact: boolean;
  showShortcuts?: boolean;
  composerKeys: WorkspacePreferences["composerKeys"];
  returnFocus: HTMLElement | null;
  opener: RefObject<HTMLButtonElement | null>;
  server: ServerPolicy | null;
  close: () => void;
  sidebar: SidebarCommandContext | null;
  preferenceContext: AccountPreferenceContext;
  saveDrafts: SaveUpdateDrafts;
  workspace: TeamWorkspace;
  cachedTimezone?: AccountTimezone;
  preferences: WorkspacePreferences | null;
}) {
  const compact = compactWindow || prefersActionSheet(compactWindow);
  const [confirmedSecurity] = useState(
    () => new WeakMap<object, OwnAccountSecurity>(),
  );
  const { feedback, failures, announcements } = useSettingsResults(language);
  const text = labels[language],
    id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLElement>(null);
  const focusSection = () => panel.current?.focus({ preventScroll: true });
  const [active, select] = useState<Section | null>(
    showShortcuts && !isMobile ? "shortcuts" : compact ? null : "notifications",
  );
  // Widening the section list opens Notifications. Keep it when narrowing again.
  if (!compact && !active) select("notifications");
  const displayTimezone = workspace.displayTimezone;
  const appearance = useSyncExternalStore(
    windowAppearance.subscribe,
    windowAppearance.getSnapshot,
  ).settings.appearance;
  const ru = language === "ru";
  const summaries: Partial<Record<Section, string>> = {
    appearance: ru
      ? { system: "Как в системе", dark: "Тёмная", light: "Светлая" }[
          appearance
        ]
      : { system: "System", dark: "Dark", light: "Light" }[appearance],
    display: preferences?.display
      ? preferences.display.useMilitaryTime
        ? ru
          ? "Время · 24 часа"
          : "24-hour time"
        : ru
          ? "Время · 12 часов"
          : "12-hour time"
      : undefined,
    sidebar: sidebar
      ? ru
        ? `Личных бесед: ${sidebar.limit}`
        : `Direct messages: ${sidebar.limit}`
      : undefined,
    security: new URL(workspace.serverUrl).host,
    app: `Ummka ${version}`,
  };
  const installing = useInstallingUpdate();
  const returning = useRef<Section | null>(null);
  const nav = useRef<HTMLElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  function back() {
    if (installing) return;
    if (compact && active) {
      returning.current = active;
      select(null);
    } else close();
  }
  useLayoutEffect(() => {
    const node = dialog.current,
      button = opener.current;
    const restoreSelection = preserveComposerSelection(returnFocus);
    node?.showModal();
    return () => {
      node?.close();
      if (returnFocus?.isConnected && returnFocus !== document.body) {
        returnFocus.focus({ preventScroll: true });
        if (document.activeElement === returnFocus) {
          restoreSelection?.();
          return;
        }
      }
      button?.focus({ preventScroll: true });
    };
  }, [opener, returnFocus]);
  const focusNavigation = useCallback(() => {
    if (compact && active) backButton.current?.focus();
    else
      nav.current
        ?.querySelector<HTMLButtonElement>(
          `[data-section="${active ?? returning.current ?? "notifications"}"]`,
        )
        ?.focus();
  }, [compact, active]);
  const revealFocus = useCallback(() => {
    const field = dialog.current?.querySelector(
      ".workspace-settings__body :focus-visible",
    );
    const palette = field
      ?.closest(".appearance-actions")
      ?.closest(".appearance-fields");
    if (palette) return revealPaletteActions(palette);
    (field?.closest(".settings-check") ?? field)?.scrollIntoView?.({
      block: "nearest",
      inline: "nearest",
    });
  }, []);
  useEffect(() => {
    if (isMobile) return;
    window.addEventListener("resize", revealFocus);
    return () => window.removeEventListener("resize", revealFocus);
  }, [revealFocus]);
  const previousCompact = useRef(compact);
  useLayoutEffect(() => {
    const resized = previousCompact.current !== compact;
    previousCompact.current = compact;
    if (resized && dialog.current?.contains(document.activeElement)) {
      // The workspace can switch layouts after the window resize event.
      if (!isMobile) revealFocus();
      return;
    }
    focusNavigation();
  }, [compact, focusNavigation, revealFocus]);
  return (
    <WindowDialog
      presentation="screen"
      className="appearance-dialog workspace-settings modal-layout"
      ref={dialog}
      aria-labelledby={id}
      onKeyDown={(event) => {
        if (active !== "shortcuts" || !isShortcutHelp(event.nativeEvent))
          return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat && !installing) close();
      }}
      onFocus={(event) => {
        if (event.target === event.currentTarget) focusNavigation();
      }}
      onCancel={(e) => {
        e.preventDefault();
        back();
      }}
    >
      <header>
        {compact && active && (
          <button
            type="button"
            disabled={installing}
            ref={backButton}
            aria-label={text.back}
            onClick={back}
          >
            <SidebarActionIcon name="back" />
          </button>
        )}
        {compact && active ? (
          <>
            <h2 className="workspace-announcement">{text.title}</h2>
            <h3 id={id}>{text[active]}</h3>
          </>
        ) : (
          <h2 id={id}>{text.title}</h2>
        )}
        <button
          type="button"
          disabled={installing}
          aria-label={text.close}
          onClick={close}
        >
          <AppearanceMark name="close" />
        </button>
      </header>
      <div
        className="workspace-settings__body"
        data-compact={compact || undefined}
      >
        {(!compact || !active) && (
          <nav
            ref={nav}
            className="settings-navigation"
            aria-label={text.title}
            {...(compact
              ? {}
              : { role: "tablist", "aria-orientation": "vertical" as const })}
          >
            {sections.map((key, i) => (
              <button
                key={key}
                type="button"
                disabled={installing}
                className="settings-tab"
                data-section={key}
                aria-label={text[key]}
                aria-describedby={
                  compact && summaries[key] ? `${id}-${key}-summary` : undefined
                }
                id={id + key}
                {...(compact
                  ? {}
                  : {
                      role: "tab",
                      "aria-selected": active === key,
                      "aria-controls": id + "-panel",
                    })}
                tabIndex={compact || active === key ? 0 : -1}
                onClick={() => select(key)}
                onKeyDown={(e) => {
                  if (compact) return;
                  const next = {
                    ArrowDown: (i + 1) % sections.length,
                    ArrowUp: (i + sections.length - 1) % sections.length,
                    Home: 0,
                    End: sections.length - 1,
                  }[e.key];
                  if (next !== undefined) {
                    e.preventDefault();
                    select(sections[next]);
                  }
                }}
              >
                <SidebarActionIcon name={sectionIcons[key]} />
                <span>
                  {text[key]}
                  {compact && summaries[key] && (
                    <small id={`${id}-${key}-summary`}>{summaries[key]}</small>
                  )}
                </span>
              </button>
            ))}
          </nav>
        )}
        {active && (
          <section
            key={active}
            ref={panel}
            onFocus={(event) =>
              event.target
                .closest(".settings-check")
                ?.setAttribute("data-focused", "")
            }
            onBlur={(event) =>
              event.target
                .closest(".settings-check")
                ?.removeAttribute("data-focused")
            }
            tabIndex={active === "shortcuts" ? 0 : -1}
            id={id + "-panel"}
            role={compact ? undefined : "tabpanel"}
            aria-labelledby={compact ? id : id + active}
            className="workspace-settings__panel"
            data-notification-editor={active === "notifications" || undefined}
            data-appearance-editor={active === "appearance" || undefined}
          >
            {!compact && <h3>{text[active]}</h3>}
            {(active === "appearance" || active === "app") && (
              <p className="settings-note">
                {language === "ru"
                  ? "Только на этом устройстве."
                  : "On this device only."}
              </p>
            )}
            {active === "notifications" && (
              <AccountNotificationSettings
                beforeRetry={focusSection}
                delivery={server?.notificationDelivery}
                collapsedThreads={preferences?.collapsedThreads === true}
                language={language}
                connection={workspace.connection}
                online={workspace.online}
                sessionIssue={workspace.sessionIssue}
              />
            )}
            {(active === "display" || active === "messages") && (
              <AccountPreferenceSettings
                page={active}
                context={preferenceContext}
                preferences={preferences}
                displayTimezone={displayTimezone}
                cachedTimezone={cachedTimezone}
                language={language}
                lockNames={server?.lockNameFormat ?? true}
                failed={(key) => feedback(key, false)}
                saved={(key) => feedback(key, true)}
                emojiPickerEnabled={server?.emojiPickerEnabled === true}
                linkPreviewsEnabled={server?.linkPreviewsEnabled === true}
                desktop={!isMobile}
              />
            )}
            {active === "shortcuts" && (
              <KeyboardShortcuts language={language} keys={composerKeys} />
            )}
            {active === "security" && (
              <SecurityPage
                confirmed={confirmedSecurity}
                beforeRetry={focusSection}
                workspace={workspace}
                language={language}
              />
            )}
            {active === "appearance" && (
              <AppearanceEditor language={language} />
            )}
            {active === "app" && (
              <>
                <DesktopStatusSettings language={language} />
                {!isMobile && <DeviceTextSettings language={language} />}
                <UpdateSettings language={language} saveDrafts={saveDrafts} />
              </>
            )}
            {active === "sidebar" && (
              <div className="settings-group settings-group--untitled">
                {sidebar ? (
                  <WindowSelect
                    label={text.limit}
                    busy={savingPreference(sidebar.actions, "limit")}
                    slow={sidebar.actions.blocked(["limit"])?.slow}
                    hint={
                      language === "ru"
                        ? "Непрочитанные и открытая беседа видны всегда. То же — «Показывать» в меню «Личных сообщений»."
                        : "Unread conversations and the open conversation always stay visible. You can also change this under Show in the Direct Messages menu."
                    }
                    value={String(sidebar.limit)}
                    options={[
                      ...new Set<number>([
                        ...conversationLimits,
                        sidebar.limit,
                      ]),
                    ]
                      .sort((a, b) => a - b)
                      .map((n) => ({
                        label: String(n),
                        value: String(n),
                      }))}
                    disabled={
                      !sidebar.online || !!sidebar.actions.blocked(["limit"])
                    }
                    disabledReason={
                      !sidebar.online ? text.unavailable : undefined
                    }
                    onChange={(value) => {
                      const limit = conversationLimits.find(
                        (n) => String(n) === value,
                      );
                      if (limit)
                        changeConversationLimit(sidebar, limit, {
                          onWriteFailure: () => feedback("limit", false),
                          onVerified: () => feedback("limit", true),
                        });
                    }}
                  />
                ) : (
                  <p className="settings-note">{text.unavailable}</p>
                )}
              </div>
            )}
            {active === "display" && (
              <p
                className={
                  displayTimezone?.readFailed
                    ? "settings-result"
                    : "workspace-announcement"
                }
              >
                <span role="status" aria-live="polite">
                  {displayTimezone?.readFailed &&
                    (ru
                      ? "Не удалось загрузить часовой пояс."
                      : "Couldn’t load the time zone.")}
                </span>
                {displayTimezone?.readFailed && (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="form-action"
                      disabled={!workspace.online}
                      onClick={() => {
                        focusSection();
                        displayTimezone.retryRead();
                      }}
                    >
                      {ru ? "Повторить" : "Retry"}
                    </button>
                  </>
                )}
              </p>
            )}
            {(active === "messages" ||
              active === "display" ||
              (active === "sidebar" && sidebar)) && (
              <PreferenceFeedback
                key={active}
                context={preferenceContext}
                section={active}
                language={language}
                failures={failures}
                beforeRetry={focusSection}
                dialog={dialog}
              />
            )}
          </section>
        )}
      </div>
      {announcements}
    </WindowDialog>
  );
}

function useSettingsResults(language: EntryLanguage) {
  const ru = language === "ru";
  const [results, setResults] = useState<PreferenceResult[]>([]);
  const titles: Record<string, string> = {
    ...accountPreferenceNames[language],
    limit: labels[language].limit,
  };
  function feedback(key: string, saved: boolean) {
    const expires = Date.now() + workspaceFeedbackDuration;
    setResults((previous) => [
      ...previous.filter((item) => item.key !== key),
      { key, expires, saved },
    ]);
  }
  const firstExpiry = results[0]?.expires;
  useEffect(() => {
    if (firstExpiry === undefined) return;
    const timer = window.setTimeout(
      () =>
        setResults((current) =>
          current.filter((item) => item.expires > firstExpiry),
        ),
      Math.max(0, firstExpiry - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [firstExpiry]);
  return {
    feedback,
    failures: results.filter((item) => !item.saved),
    announcements: (
      <div
        className="workspace-announcement"
        role="status"
        aria-live="polite"
        aria-atomic="false"
        aria-relevant="additions"
      >
        {results
          .filter((item) => item.saved)
          .map((item) => (
            <span key={item.key + item.expires}>
              {ru
                ? `Сохранена настройка «${titles[item.key]}».`
                : `Saved “${titles[item.key]}”.`}
            </span>
          ))}
      </div>
    ),
  };
}

function KeyboardShortcuts({
  language,
  keys,
}: {
  language: EntryLanguage;
  keys: WorkspacePreferences["composerKeys"];
}) {
  const ru = language === "ru";
  const mod = usesCommandKey ? "⌘" : "Ctrl";
  const alt = usesCommandKey ? "⌥" : "Alt";
  const labels = zoomLabels(ru);
  function group(title: string, rows: [string, string | undefined][]) {
    return (
      <section className="settings-group">
        <h4>{title}</h4>
        <dl>
          {rows.map(
            ([action, key]) =>
              key && (
                <div key={action}>
                  <dt>{action}</dt>
                  <dd>
                    <kbd>{key}</kbd>
                  </dd>
                </div>
              ),
          )}
        </dl>
      </section>
    );
  }
  return (
    <div className="settings-shortcuts">
      {group(ru ? "Поле сообщения" : "Message field", [
        [
          ru
            ? "Код (несколько строк — блок)"
            : "Code (block for multiple lines)",
          `${mod} ${alt} C`,
        ],
        [ru ? "Полужирный" : "Bold", `${mod} B`],
        [ru ? "Курсив" : "Italic", `${mod} I`],
        [ru ? "Зачёркнутый" : "Strikethrough", `Shift ${alt} X`],
        [ru ? "Вставить ссылку" : "Insert link", `${mod} ${alt} K`],
        [
          ru ? "Ссылка из выделенного текста" : "Link selected text",
          `${mod} K`,
        ],
        [ru ? "Нумерованный список" : "Numbered list", `Shift ${alt} 7`],
        [ru ? "Маркированный список" : "Bulleted list", `Shift ${alt} 8`],
        [ru ? "Цитата" : "Quote", `Shift ${alt} 9`],
        [ru ? "Панель форматирования" : "Formatting bar", `${mod} ${alt} T`],
        [
          ru ? "Предпросмотр" : "Preview",
          usesCommandKey ? "Shift ⌘ P" : "Ctrl Alt P",
        ],
        [ru ? "Вставить эмодзи" : "Insert emoji", `${mod} ${alt} E`],
        [ru ? "Прикрепить файл" : "Attach a file", `${mod} U`],
      ])}
      {group(ru ? "Отправка и подсказки" : "Sending and suggestions", [
        [
          ru ? "Отправить" : "Send",
          keys && (keys.sendOnCtrlEnter ? mod + " Enter" : "Enter"),
        ],
        [
          ru ? "Отправить из блока кода" : "Send from a code block",
          keys?.codeBlockOnCtrlEnter && !keys.sendOnCtrlEnter
            ? mod + " Enter"
            : undefined,
        ],
        [ru ? "Новая строка" : "New line", "Shift Enter"],
        [ru ? "Выбрать подсказку" : "Accept suggestion", "Enter"],
        [
          ru
            ? "Закрыть подсказки или предпросмотр"
            : "Dismiss suggestions or preview",
          "Esc",
        ],
        [
          ru ? "Реакция на последнее сообщение" : "React to the last message",
          `${mod} Shift \\`,
        ],
      ])}
      {group(ru ? "В пустом поле" : "In an empty message field", [
        [
          ru ? "Править своё последнее сообщение" : "Edit your last message",
          "↑",
        ],
        [
          ru ? "История отправленных сообщений" : "Sent message history",
          `${mod} ↑ / ↓`,
        ],
        [
          ru
            ? "Ответить на последнее сообщение канала"
            : "Reply to the last channel message",
          "Shift ↑",
        ],
      ])}
      {group(ru ? "Приложение" : "App", [
        [ru ? "Сочетания клавиш" : "Keyboard shortcuts", `${mod} /`],
        [ru ? "Открыть настройки" : "Open settings", `${mod} ,`],
        [
          ru
            ? "Найти канал или личную переписку"
            : "Find a channel or direct message",
          `${mod} K`,
        ],
        [labels["zoom-in"], `${mod} +`],
        [labels["zoom-out"], `${mod} −`],
        [labels["zoom-reset"], `${mod} 0`],
      ])}
      {group(ru ? "Поиск" : "Search", [
        [
          ru ? "Искать в текущем канале" : "Search this channel",
          `Shift ${mod} F`,
        ],
        [ru ? "Следующий результат поиска" : "Next search result", `${mod} G`],
        [
          ru ? "Предыдущий результат поиска" : "Previous search result",
          `Shift ${mod} G`,
        ],
      ])}
      {group(ru ? "Навигация" : "Navigation", [
        [ru ? "Назад" : "Back", usesCommandKey ? "⌘ [" : "Alt ←"],
        [
          ru
            ? "Соседнее обсуждение в «Тредах»"
            : "Adjacent discussion in Threads",
          "↑ / ↓",
        ],
        [
          ru
            ? "Добавить канал к выбору или убрать"
            : "Toggle channel selection",
          `${mod} Enter`,
        ],
        [
          ru ? "Выбрать каналы подряд" : "Select a range of channels",
          "Shift Enter",
        ],
        [
          ru ? "Начать перемещение канала" : "Start moving a channel",
          ru ? "Пробел" : "Space",
        ],
        [ru ? "Переместить" : "Move", "↑ / ↓"],
        [ru ? "Завершить перемещение" : "Finish moving", "Enter"],
        [
          ru
            ? "Отменить перемещение или снять выбор"
            : "Cancel move or clear selection",
          "Esc",
        ],
        [ru ? "Переместить категорию" : "Move a category", `${alt} ↑ / ↓`],
      ])}
    </div>
  );
}

function DeviceTextSettings({ language }: { language: EntryLanguage }) {
  const enabled = useDeviceSpelling(),
    [error, failed] = useState(false),
    ru = language === "ru";
  return (
    <section className="settings-group">
      <h4>{ru ? "Текст и файлы" : "Text and files"}</h4>
      <label
        className="settings-check"
        data-disabled={enabled === null || undefined}
      >
        <input
          type="checkbox"
          checked={enabled === true}
          disabled={enabled === null}
          onChange={(event) => {
            try {
              saveDeviceSpelling(event.target.checked);
              failed(false);
            } catch {
              failed(true);
            }
          }}
        />
        {ru ? "Проверять орфографию" : "Check spelling"}
      </label>
      {(error || enabled === null) && (
        <p role="alert">
          {ru
            ? "Не удалось сохранить настройку на устройстве."
            : "Device settings storage is unavailable."}
        </p>
      )}
    </section>
  );
}

function SecurityPage({
  confirmed,
  beforeRetry,
  workspace,
  language,
}: {
  workspace: TeamWorkspace;
  language: EntryLanguage;
  confirmed: WeakMap<object, OwnAccountSecurity>;
  beforeRetry: () => void;
}) {
  const [error, setError] = useState(false);
  const open = (url: string) => {
    setError(false);
    void openExternalPostLink(url).catch(() => setError(true));
  };
  return (
    <>
      <AccountSecuritySettings
        confirmed={confirmed}
        beforeRetry={beforeRetry}
        workspace={workspace}
        language={language}
        openInBrowser={open}
      />
      {error && (
        <p role="alert">
          {language === "ru"
            ? "Не удалось открыть браузер. Попробуйте ещё раз."
            : "Couldn’t open the browser. Try again."}
        </p>
      )}
    </>
  );
}

function PreferenceFeedback({
  context,
  section,
  language,
  failures,
  beforeRetry,
  dialog,
}: {
  context: AccountPreferenceContext;
  section: "messages" | "display" | "sidebar";
  language: EntryLanguage;
  failures: PreferenceResult[];
  beforeRetry: () => void;
  dialog: RefObject<HTMLDialogElement | null>;
}) {
  const keys: (keyof typeof names)[] =
    section === "display"
      ? [
          "clock",
          "accountTimezone",
          "nameFormat",
          "quickReactions",
          "clickToReply",
          "postPresence",
          "linkPreviews",
          "collapsePreviews",
          "renderEmoticons",
        ]
      : section === "sidebar"
        ? ["limit"]
        : ["send"];
  const names: Record<string, string> = {
    ...accountPreferenceNames[language],
    limit: labels[language].limit,
  };
  const operations = keys.map((key) => ({
    key,
    operation: context.actions.blocked([key]),
  }));
  const accountLanguage = useContext(AccountDisplayLanguage);
  const languageResult = useInlineAccountFeedback(
    section === "display" ? context.connection : null,
    "accountLocale",
    dialog,
  );
  const retries = operations.flatMap(({ key, operation }) =>
    operation && (operation.phase === "retry" || operation.rechecking)
      ? [
          {
            key,
            busy: operation.phase === "checking",
            retry: () => context.actions.retry(operation),
          },
        ]
      : [],
  );
  if (
    section === "display" &&
    (accountLanguage?.verificationPending || accountLanguage?.rechecking)
  )
    retries.push({
      key: "accountLocale",
      busy: Boolean(accountLanguage.rechecking),
      retry: accountLanguage.check,
    });
  const ru = language === "ru";
  const savedLanguage = languageResult?.options.tone === "success";
  return (
    <>
      {section === "display" && (
        <div
          className={
            savedLanguage ? "settings-result" : "workspace-announcement"
          }
          role="status"
          aria-live="polite"
        >
          {savedLanguage && languageResult.message}
        </div>
      )}
      {languageResult?.options.tone === "error" && (
        <p className="settings-result" role="alert">
          {languageResult.message}
        </p>
      )}
      {failures
        .filter((item) => keys.some((key) => key === item.key))
        .map((item) => (
          <p key={item.key} className="settings-result" role="alert">
            {ru
              ? `Не удалось сохранить «${names[item.key]}».`
              : `Couldn’t save “${names[item.key]}”.`}
          </p>
        ))}
      {retries.map(({ key, busy, retry }) => (
        <div key={key} className="settings-result" role="status">
          {ru
            ? `Не удалось подтвердить «${names[key]}».`
            : `Couldn’t confirm “${names[key]}”.`}{" "}
          <button
            type="button"
            className="form-action"
            disabled={!context.online || busy}
            aria-busy={busy || undefined}
            onClick={() => {
              beforeRetry();
              retry();
            }}
          >
            {ru ? `Проверить «${names[key]}»` : `Check “${names[key]}”`}
          </button>
        </div>
      ))}
      <div role="status" className="form-progress">
        {operations.map(
          ({ key, operation }) =>
            operation &&
            operation.phase !== "retry" && (
              <span key={key}>
                {ru ? `Сохраняем «${names[key]}»…` : `Saving “${names[key]}”…`}
              </span>
            ),
        )}
        {section === "display" &&
          accountLanguage?.changing &&
          !accountLanguage.verificationPending &&
          (ru
            ? `Сохраняем «${names.accountLocale}»…`
            : `Saving “${names.accountLocale}”…`)}
      </div>
    </>
  );
}
