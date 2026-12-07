import { isMobile } from "../build-platform";
import { WindowSelect } from "../controls/WindowSelect";
import type { EntryLanguage } from "../entry/language";
import { desktopNotificationSound } from "../mattermost/desktop-notification-sound";
import type { ServerPolicy } from "../mattermost/workspace-preferences";
import { notificationCopy } from "./channel-notification-copy";
import { notificationSounds } from "./notification-sounds";
import {
  type NotificationValues,
  useAccountNotificationForm,
} from "./use-account-notification-form";
import type { WorkspaceConnection } from "./use-workspace-read";

export type { NotificationValues } from "./use-account-notification-form";

function returnFocusToLevel(input: HTMLInputElement | null) {
  if (!input) return;
  return () => {
    if (input.ownerDocument.activeElement === input)
      input
        .closest("section")
        ?.querySelector<HTMLButtonElement>(".window-select__trigger")
        ?.focus({ preventScroll: true });
  };
}

function returnFocusToGroup(row: HTMLDivElement | null) {
  if (!row) return;
  return () => {
    if (row.contains(row.ownerDocument.activeElement))
      row
        .closest("section")
        ?.querySelector("h4")
        ?.focus({ preventScroll: true });
  };
}

export function AccountNotificationSettings({
  connection,
  confirmed,
  delivery,
  collapsedThreads,
  online,
  language,
  beforeRetry,
  sessionIssue,
}: {
  connection: Pick<
    WorkspaceConnection,
    "readOwnNotificationSettings" | "updateOwnNotification"
  >;
  confirmed?: WeakMap<object, NotificationValues>;
  delivery?: ServerPolicy["notificationDelivery"];
  collapsedThreads: boolean;
  online: boolean;
  language: EntryLanguage;
  beforeRetry?: () => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const ru = language === "ru";
  const { values, profile, available, failed, disabled, retry, save, changes } =
    useAccountNotificationForm(
      connection,
      confirmed,
      online,
      delivery?.push === true,
      collapsedThreads,
      sessionIssue,
    );
  const labels = notificationCopy[language];
  function deviceTitle(kind: string, title: string) {
    if (kind === "desktop" || kind === "desktopThreads")
      return (ru ? "На компьютере · " : "Desktop · ") + title;
    if (kind === "push" || kind === "pushThreads")
      return (ru ? "На телефоне · " : "Mobile · ") + title;
    return title;
  }
  function level(kind: "desktop" | "push", title: string) {
    const value = values?.[kind];
    if (!value) return null;
    const suggested =
      !profile?.[kind] &&
      !changes.some(
        (item) => item.change.kind === kind && item.status === "pending",
      );
    const options: { value: string; label: string; disabledReason?: string }[] =
      Object.entries(labels.levels).map(([value, label]) => ({
        value,
        label,
      }));
    if (!options.some((option) => option.value === value))
      options.push({
        value,
        label: value,
        disabledReason: ru
          ? "Этот уровень недоступен"
          : "This level is unavailable",
      });
    return (
      <>
        <WindowSelect
          label={title}
          value={value}
          options={options}
          commitUnchanged={suggested}
          describedBy={suggested ? `notification-default-${kind}` : undefined}
          disabled={disabled}
          onChange={(value) => {
            if (value === "all" || value === "mention" || value === "none")
              void save({ kind, value }, deviceTitle(kind, title));
          }}
        />
        {suggested && (
          <small id={`notification-default-${kind}`}>
            {ru
              ? "Уровень ещё не сохранён. Выберите значение, чтобы применить его."
              : "No level is saved. Select a value to apply it."}
          </small>
        )}
      </>
    );
  }
  function toggle(
    kind: "desktopThreads" | "pushThreads" | "channel",
    title: string,
  ) {
    if (values?.[kind] === undefined) return null;
    const suggested =
      kind !== "channel" &&
      !profile?.[kind] &&
      !changes.some(
        (item) => item.change.kind === kind && item.status === "pending",
      );
    return (
      <label className="settings-check">
        <input
          ref={kind !== "channel" ? returnFocusToLevel : undefined}
          type="checkbox"
          aria-label={title}
          disabled={disabled}
          checked={
            !suggested && values[kind] === (kind === "channel" ? "true" : "all")
          }
          aria-describedby={
            kind !== "channel" ? `notification-help-${kind}` : undefined
          }
          onChange={(event) =>
            void save(
              { kind, value: event.target.checked },
              deviceTitle(kind, title),
            )
          }
        />
        <span>
          <span>{title}</span>
          {kind !== "channel" && (
            <small id={`notification-help-${kind}`}>
              {suggested
                ? ru
                  ? "Не задано. Включите, чтобы получать ответы даже без упоминания."
                  : "Not set. Select to receive replies even without a mention."
                : ru
                  ? "Даже без упоминания"
                  : "Even without a mention"}
            </small>
          )}
        </span>
      </label>
    );
  }
  function sound(title: string) {
    if (!values) return null;
    const { enabled, melody } = desktopNotificationSound(values, {});
    const options: { value: string; label: string; disabledReason?: string }[] =
      [
        { value: "Off", label: labels.sounds.off },
        ...notificationSounds.map((value) => ({
          value,
          label: labels.sounds[value],
        })),
      ];
    if (!options.some((option) => option.value === melody))
      options.push({
        value: melody,
        label: melody,
        disabledReason: labels.soundUnavailable,
      });
    return (
      <WindowSelect
        label={title}
        value={enabled ? melody : "Off"}
        options={options}
        disabled={disabled}
        onChange={(value) => {
          const choice =
            value === "Off"
              ? value
              : notificationSounds.find((sound) => sound === value);
          if (choice) void save({ kind: "sound", value: choice }, title);
        }}
      />
    );
  }
  const names: Record<string, string> = ru
    ? {
        all: "Все сообщения",
        mention: "Упоминания",
        none: "Не присылать",
        true: "Включено",
        false: "Выключено",
      }
    : {
        all: "All messages",
        mention: "Mentions",
        none: "None",
        true: "On",
        false: "Off",
      };
  const groups: [
    string,
    [keyof NotificationValues, string][],
    ("push" | "email")?,
  ][] = [
    [
      ru ? "На компьютере" : "Desktop",
      [
        ["desktop", ru ? "Уведомлять о" : "Notify me about"],
        [
          "desktopThreads",
          ru ? "Ответы в отслеживаемых тредах" : "Followed thread replies",
        ],
        ["desktopSound", ru ? "Звук" : "Sound"],
      ],
    ],
    [
      ru ? "На телефоне" : "Mobile",
      [
        ["push", ru ? "Уведомлять о" : "Notify me about"],
        [
          "pushThreads",
          ru ? "Ответы в отслеживаемых тредах" : "Followed thread replies",
        ],
      ],
      "push",
    ],
    [
      ru ? "Упоминания" : "Mentions",
      [
        ["firstName", ru ? "По имени" : "First name"],
        ["channel", "@channel, @here, @all"],
        ["mentionKeys", ru ? "Ключевые слова" : "Keywords"],
      ],
    ],
    [
      ru ? "Почта" : "Email",
      [["email", ru ? "Письма об активности" : "Email notifications"]],
      "email",
    ],
  ];
  if (isMobile)
    groups.sort((a, b) => Number(b[2] === "push") - Number(a[2] === "push"));
  return (
    <div className="settings-fields account-notifications">
      {!online && (
        <p role="status">
          {ru ? "Нет подключения к серверу." : "You’re offline."}
        </p>
      )}
      {online && failed && (
        <div role="alert">
          {ru
            ? "Не удалось загрузить настройки."
            : "Couldn’t load your settings."}{" "}
          <button
            type="button"
            className="entry-secondary"
            onClick={() => {
              beforeRetry?.();
              retry();
            }}
          >
            {ru ? "Повторить" : "Retry"}
          </button>
        </div>
      )}
      {online && !failed && !values && (
        <p role="status">{ru ? "Загружаем настройки…" : "Loading settings…"}</p>
      )}
      {values && (
        <>
          <p className="settings-note">
            {ru
              ? "Действуют во всех каналах с уведомлениями «по умолчанию». Свои настройки канала — в его меню."
              : "Applies to channels using the account defaults. Change a channel’s notifications in its menu."}
          </p>
          <div role="status" aria-live="polite" aria-atomic="true">
            {changes.map(({ change, title, status }) => {
              if (status === "pending")
                return (
                  <p key={change.kind}>
                    {ru ? `Сохраняем «${title}»…` : `Saving “${title}”…`}
                  </p>
                );
              if (status === "saved")
                return (
                  <p key={change.kind}>
                    {ru ? `Сохранено: ${title}.` : `Saved “${title}”.`}
                  </p>
                );
              if (status === "verified")
                return (
                  <p key={change.kind}>
                    {ru
                      ? `Проверили «${title}». Показано значение с сервера.`
                      : `Checked “${title}”. Showing the server’s current setting.`}
                  </p>
                );
              return null;
            })}
          </div>
          {changes
            .filter((item) => item.status === "refused")
            .map(({ change, title }) => {
              return (
                <div key={change.kind} role="alert">
                  {ru
                    ? `Не удалось сохранить «${title}».`
                    : `Couldn’t save “${title}”.`}{" "}
                  <button
                    type="button"
                    className="entry-secondary"
                    aria-label={ru ? `Повторить: ${title}` : `Retry: ${title}`}
                    disabled={disabled || !available(change.kind)}
                    onClick={() => {
                      beforeRetry?.();
                      save(change, title);
                    }}
                  >
                    {ru ? "Повторить" : "Retry"}
                  </button>
                </div>
              );
            })}
          {groups.map(([title, rows, route]) => {
            if (route && delivery?.[route] !== true) {
              const disabled = delivery?.[route] === false;
              return (
                <section key={title}>
                  <h4 tabIndex={route === "push" ? -1 : undefined}>{title}</h4>
                  <p>
                    {disabled
                      ? ru
                        ? "Доставка отключена администратором."
                        : "Delivery is disabled by your administrator."
                      : ru
                        ? "Нет данных о доступности доставки на сервере."
                        : "Server delivery status is unavailable."}
                  </p>
                </section>
              );
            }
            const known = rows.filter(([key]) => {
              if (key !== "desktopSound" && values[key] === undefined)
                return false;
              return available(key);
            });
            return (
              known.length > 0 && (
                <section key={title}>
                  <h4 tabIndex={route === "push" ? -1 : undefined}>{title}</h4>
                  {known.map(([key, label]) => {
                    if (key === "desktop" || key === "push")
                      return (
                        <div
                          key={key}
                          ref={key === "push" ? returnFocusToGroup : undefined}
                        >
                          {level(key, label)}
                        </div>
                      );
                    if (key === "desktopSound")
                      return <div key={key}>{sound(label)}</div>;
                    if (
                      key === "desktopThreads" ||
                      key === "pushThreads" ||
                      key === "channel"
                    )
                      return <div key={key}>{toggle(key, label)}</div>;
                    return (
                      <dl key={key} className="settings-values">
                        <div>
                          <dt>{label}</dt>
                          <dd>
                            {(key !== "mentionKeys" &&
                            Object.hasOwn(names, values[key] ?? "")
                              ? names[values[key] ?? ""]
                              : values[key]) || "—"}
                          </dd>
                        </div>
                      </dl>
                    );
                  })}
                </section>
              )
            );
          })}
        </>
      )}
    </div>
  );
}
