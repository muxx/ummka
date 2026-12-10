import { useContext, useId } from "react";
import { usesCommandKey } from "../build-platform";
import { WindowSelect } from "../controls/WindowSelect";
import { AccountDisplayLanguage } from "../entry/account-display-language.ts";
import {
  accountLanguageName,
  type EntryLanguage,
  isEntryLanguage,
} from "../entry/language";
import {
  type AccountDisplaySetting,
  matchesAccountDisplaySetting,
  previewAccountDisplaySetting,
} from "../mattermost/account-display-setting";
import type { WorkspacePreferences } from "../mattermost/workspace-preferences";
import type { SidebarCommandContext } from "./SidebarCommands";
import { verifyPreference } from "./use-sidebar-actions";

export const accountPreferenceNames = {
  ru: {
    clock: "Время",
    nameFormat: "Имена людей",
    postPresence: "Статус на аватарах",
    send: "Отправка",
    collapsePreviews: "Изображения",
    linkPreviews: "Предпросмотр ссылок",
    quickReactions: "Недавние реакции при наведении",
    clickToReply: "Открывать тред щелчком по сообщению",
    renderEmoticons: "Заменять :) на эмодзи",
    accountLocale: "Язык",
  },
  en: {
    clock: "Time",
    nameFormat: "Teammate names",
    postPresence: "Show online availability on profile images",
    send: "Send messages",
    collapsePreviews: "Images",
    linkPreviews: "Link previews",
    quickReactions: "Recent reactions on hover",
    clickToReply: "Open threads by clicking a message",
    renderEmoticons: "Render emoticons as emojis",
    accountLocale: "Language",
  },
};

export function AccountPreferenceSettings({
  page,
  preferences,
  context,
  language,
  lockNames,
  desktop,
  linkPreviewsEnabled,
  emojiPickerEnabled,
  saved,
  failed,
}: {
  page: "display" | "messages";
  preferences: WorkspacePreferences | null;
  context: SidebarCommandContext | null;
  language: EntryLanguage;
  lockNames: boolean;
  desktop: boolean;
  linkPreviewsEnabled: boolean;
  emojiPickerEnabled: boolean;
  saved: (key: string, title: string) => void;
  failed: (key: string, title: string) => void;
}) {
  const ru = language === "ru";
  const accountLanguage = useContext(AccountDisplayLanguage);
  const offlineId = useId();
  const label = (r: string, e: string) => (ru ? r : e);
  const names = accountPreferenceNames[language];
  const mod = usesCommandKey ? "⌘" : "Ctrl";
  const display = preferences?.display,
    composer = preferences?.composerKeys;
  if (!context || !preferences || (page === "display" ? !display : !composer))
    return (
      <p role="status">
        {label(
          "Настройки аккаунта ещё не загружены.",
          "Account settings haven’t loaded yet.",
        )}
      </p>
    );
  const reason = context.online
    ? undefined
    : label(
        "Для изменения подключитесь к серверу.",
        "Connect to the server to change this setting.",
      );
  // One notice explains the offline state; each control refers to it.
  const offline = reason && (
    <p className="settings-offline" id={offlineId}>
      {reason}
    </p>
  );
  const disabled = (kind: AccountDisplaySetting["kind"]) =>
    !context.online || !!context.actions.blocked([kind]);
  function save(setting: AccountDisplaySetting, title: string) {
    if (!context?.online || (setting.kind === "nameFormat" && lockNames))
      return;
    const { connection, actions } = context;
    actions.run({
      target: "preferences",
      keys: [setting.kind],
      onVerified: () => saved(setting.kind, title),
      onWriteFailure: () => failed(setting.kind, title),
      previewPreferences: (current) =>
        previewAccountDisplaySetting(current, setting),
      write: (signal) =>
        connection.updateAccountDisplaySetting(setting, signal),
      verify: verifyPreference(connection, (current) =>
        matchesAccountDisplaySetting(current, setting),
      ),
    });
  }
  function toggle(
    kind:
      | "quickReactions"
      | "linkPreviews"
      | "postPresence"
      | "clickToReply"
      | "renderEmoticons",
    title: string,
    checked: boolean,
    help?: string,
  ) {
    const unavailable = disabled(kind);
    const helpId = help ? `${offlineId}-${kind}` : undefined;
    return (
      <label
        className="settings-check"
        data-disabled={unavailable || undefined}
      >
        <input
          type="checkbox"
          checked={checked}
          aria-disabled={unavailable || undefined}
          aria-label={title}
          aria-describedby={
            [helpId, reason && offlineId].filter(Boolean).join(" ") || undefined
          }
          onChange={(event) => {
            if (!unavailable)
              save({ kind, value: event.target.checked }, title);
          }}
        />
        <span>
          <span>{title}</span>
          {help && <small id={helpId}>{help}</small>}
        </span>
      </label>
    );
  }
  function select(
    kind: "clock" | "nameFormat" | "send" | "collapsePreviews",
    title: string,
    value: string,
    options: readonly (readonly [string, string])[],
    mutation: (value: string) => AccountDisplaySetting | undefined,
    locked?: string,
  ) {
    return (
      <WindowSelect
        label={title}
        value={value}
        options={options.map(([value, label]) => ({ value, label }))}
        onChange={(value) => {
          const setting = mutation(value);
          if (setting) save(setting, title);
        }}
        disabled={disabled(kind) || !!locked}
        disabledReason={locked}
        describedBy={reason && offlineId}
      />
    );
  }
  if (page === "messages" && composer) {
    const current = composer.sendOnCtrlEnter
      ? "mod"
      : composer.codeBlockOnCtrlEnter
        ? "code"
        : "enter";
    return (
      <div className="settings-fields" data-page="messages">
        {offline}
        <h4>{label("Редактор", "Composer")}</h4>
        {select(
          "send",
          names.send,
          current,
          [
            [
              "enter",
              label(
                "Enter, новая строка — Shift+Enter",
                "Enter, new line with Shift+Enter",
              ),
            ],
            [
              "mod",
              label(
                `${mod}+Enter, Enter — новая строка`,
                `${mod}+Enter, new line with Enter`,
              ),
            ],
            [
              "code",
              label(
                `${mod}+Enter только в блоке кода`,
                `${mod}+Enter in code blocks only`,
              ),
            ],
          ],
          (value) => {
            if (value === "enter" || value === "mod" || value === "code")
              return { kind: "send", value };
          },
        )}
      </div>
    );
  }
  if (!display) return null;
  return (
    <div className="settings-fields">
      {offline}
      <h4>{label("Сообщения", "Messages")}</h4>
      {desktop &&
        toggle(
          "clickToReply",
          names.clickToReply,
          display.clickToReply !== false,
        )}
      {desktop &&
        emojiPickerEnabled &&
        toggle(
          "quickReactions",
          names.quickReactions,
          display.oneClickReactionsEnabled,
        )}
      {toggle(
        "renderEmoticons",
        names.renderEmoticons,
        display.renderEmoticons !== false,
      )}
      {linkPreviewsEnabled &&
        toggle(
          "linkPreviews",
          names.linkPreviews,
          display.linkPreviews !== false,
        )}
      {desktop &&
        select(
          "collapsePreviews",
          names.collapsePreviews,
          display.collapsePreviews ? "collapsed" : "expanded",
          [
            ["expanded", label("Развёрнуты", "Expanded")],
            ["collapsed", label("Свёрнуты", "Collapsed")],
          ],
          (value) => ({
            kind: "collapsePreviews",
            value: value === "collapsed",
          }),
        )}
      <h4>{label("Люди и время", "People and time")}</h4>
      {select(
        "nameFormat",
        names.nameFormat,
        preferences.nameFormat,
        [
          ["full_name", label("Имя и фамилия", "Full name")],
          [
            "nickname_full_name",
            label("Псевдоним, иначе имя", "Nickname or full name"),
          ],
          ["username", label("Логин", "Username")],
        ],
        (value) => {
          if (
            value === "username" ||
            value === "full_name" ||
            value === "nickname_full_name"
          )
            return { kind: "nameFormat", value };
        },
        lockNames
          ? label(
              "Задаёт администратор сервера",
              "Set by your server administrator",
            )
          : undefined,
      )}
      {toggle(
        "postPresence",
        names.postPresence,
        display.showPostPresence !== false,
        label("В сети, отошёл, не беспокоить", "Online, away, do not disturb"),
      )}
      {select(
        "clock",
        names.clock,
        display.useMilitaryTime ? "24" : "12",
        [
          ["24", label("24 часа · 16:05", "24-hour · 16:05")],
          ["12", label("12 часов · 4:05 PM", "12-hour · 4:05 PM")],
        ],
        (value) => ({ kind: "clock", value: value === "24" }),
      )}
      {accountLanguage && (
        <AccountLanguageSelect
          preference={accountLanguage}
          language={language}
          offlineId={reason && offlineId}
          report={context.report}
        />
      )}
    </div>
  );
}

function AccountLanguageSelect({
  preference,
  language,
  offlineId,
  report,
}: {
  preference: NonNullable<React.ContextType<typeof AccountDisplayLanguage>>;
  language: EntryLanguage;
  offlineId?: string;
  report: SidebarCommandContext["report"];
}) {
  const { locale, availableLanguages, canChange, change, changing } =
    preference;
  const title = accountPreferenceNames[language].accountLocale;
  const ru = language === "ru";
  const options = [
    { value: "ru" as const, label: "Русский" },
    { value: "en" as const, label: "English" },
  ].filter(
    ({ value }) => !availableLanguages || availableLanguages.includes(value),
  );
  const current = locale || language;
  const unavailable = !options.some(({ value }) => value === current);
  const unsupported = Boolean(locale) && !isEntryLanguage(current);
  const serverRestricted = Boolean(locale) && unavailable && !unsupported;
  const unavailableLabel = unsupported
    ? " (not supported)"
    : serverRestricted
      ? " (unavailable on this server)"
      : "";
  const hint = [];
  if (unsupported)
    hint.push(
      "Ummka is using English for the interface and dates because this account language isn’t supported.",
    );
  if (serverRestricted)
    hint.push(
      "Ummka is using English for the interface and dates because this account language isn’t available on this server.",
    );
  if (options.length === 0)
    hint.push(
      ru
        ? "На этом сервере нет языков, которые поддерживает Умка."
        : "No languages supported by Ummka are available on this server.",
    );
  return (
    <WindowSelect
      label={title}
      value={current}
      options={[
        ...(unavailable
          ? [
              {
                value: current,
                label: accountLanguageName(current) + unavailableLabel,
                disabledReason: !locale
                  ? ru
                    ? "Текущий язык интерфейса"
                    : "Current interface language"
                  : "Current Mattermost account language",
              },
            ]
          : []),
        ...options,
      ]}
      hint={hint.join(" ") || (ru ? "Интерфейс и даты" : "Interface and dates")}
      disabled={!canChange || changing || options.length === 0}
      describedBy={offlineId}
      commitUnchanged={!locale}
      onChange={(value) => {
        if (!isEntryLanguage(value)) return;
        void change(value).then((confirmed) => {
          const currentLanguage = confirmed ? value : language;
          const name = accountPreferenceNames[currentLanguage].accountLocale;
          const message = confirmed
            ? currentLanguage === "ru"
              ? `Сохранена настройка «${name}».`
              : `Saved “${name}”.`
            : currentLanguage === "ru"
              ? `Не удалось сохранить «${name}».`
              : `Couldn’t save “${name}”.`;
          report(message, {
            key: "accountLocale",
            scope: "account",
            tone: confirmed ? "success" : "error",
          });
        });
      }}
    />
  );
}
