import { useLayoutEffect, useRef } from "react";
import { isMobile } from "../build-platform";
import { WindowSelect } from "../controls/WindowSelect";
import { notificationSounds } from "../device/notification-sounds";
import type { EntryLanguage } from "../entry/language";
import { desktopNotificationSound } from "../mattermost/desktop-notification-sound";
import type { ServerPolicy } from "../mattermost/workspace-preferences";
import { notificationCopy } from "./channel-notification-copy";
import {
  type NotificationValues,
  useAccountNotificationForm,
} from "./use-account-notification-form";
import { useNotificationSoundPreview } from "./use-notification-sound-preview.ts";
import type { WorkspaceConnection } from "./use-workspace-read";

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

export function AccountNotificationSettings({
  connection,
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
  delivery?: ServerPolicy["notificationDelivery"];
  collapsedThreads: boolean;
  online: boolean;
  language: EntryLanguage;
  beforeRetry?: () => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const ru = language === "ru";
  const preview = useNotificationSoundPreview(connection);
  const { values, profile, available, failed, disabled, retry, save, changes } =
    useAccountNotificationForm(
      connection,
      online,
      delivery?.push === true,
      collapsedThreads,
      sessionIssue,
    );
  const pending = (kind: string) =>
    changes.find(
      (item) => item.change.kind === kind && item.status === "pending",
    );
  const mobileHeading = useRef<HTMLHeadingElement>(null);
  const mobileControl = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (delivery?.push === true) return;
    const previous = mobileControl.current;
    const heading = mobileHeading.current;
    const active = heading?.ownerDocument.activeElement;
    if (
      previous &&
      !previous.isConnected &&
      heading &&
      (active === heading.ownerDocument.body ||
        active === heading.closest("dialog"))
    )
      heading.focus({ preventScroll: true });
    mobileControl.current = null;
  }, [delivery?.push]);
  const labels = notificationCopy[language];
  const titles = notificationTitles(language);
  const rowsWithTitles = changes.map((item) => ({
    ...item,
    title: titles[item.change.kind],
  }));
  function level(kind: "desktop" | "push", title: string) {
    const value = values?.[kind];
    if (!value) return null;
    const suggested = !profile?.[kind];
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
          busy={Boolean(pending(kind))}
          slow={pending(kind)?.slow}
          options={options}
          commitUnchanged={suggested && !pending(kind)}
          describedBy={suggested ? `notification-default-${kind}` : undefined}
          disabled={disabled}
          onChange={(value) => {
            if (value === "all" || value === "mention" || value === "none")
              void save({ kind, value });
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
    const suggested = kind !== "channel" && !profile?.[kind];
    return (
      <label
        className="settings-check"
        data-disabled={disabled || undefined}
        data-busy={Boolean(pending(kind)) || undefined}
        data-slow={pending(kind)?.slow}
      >
        <input
          ref={kind !== "channel" ? returnFocusToLevel : undefined}
          type="checkbox"
          aria-label={title}
          aria-busy={Boolean(pending(kind)) || undefined}
          disabled={disabled}
          checked={
            (!suggested || Boolean(pending(kind))) &&
            values[kind] === (kind === "channel" ? "true" : "all")
          }
          aria-describedby={
            kind !== "channel" ? `notification-help-${kind}` : undefined
          }
          onChange={(event) => void save({ kind, value: event.target.checked })}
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
        busy={Boolean(pending("sound"))}
        slow={pending("sound")?.slow}
        commitUnchanged={!enabled}
        options={options}
        disabled={disabled}
        onChange={(value) => {
          const choice =
            value === "Off"
              ? value
              : notificationSounds.find((sound) => sound === value);
          if (!choice) return;
          preview(choice === "Off" ? "off" : choice);
          // A refused write can restore Off while the preview is still playing.
          if (choice === "Off" && !enabled) return;
          void save({ kind: "sound", value: choice });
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
  const groups = notificationGroups(ru);
  if (isMobile)
    groups.sort((a, b) => Number(b[2] === "push") - Number(a[2] === "push"));
  return (
    <>
      <div className="account-notifications">
        {!online && (
          <p className="settings-offline" role="status">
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
              className="form-action"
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
          <p role="status">
            {ru ? "Загружаем настройки…" : "Loading settings…"}
          </p>
        )}
        {values && (
          <>
            <p className="settings-note">
              {ru
                ? "Действуют во всех каналах с уведомлениями «по умолчанию». Свои настройки канала — в его меню."
                : "Applies to channels using the account defaults. Change a channel’s notifications in its menu."}
            </p>
            {groups.map(([title, rows, route]) => {
              if (route && delivery?.[route] !== true) {
                const disabled = delivery?.[route] === false;
                return (
                  <section
                    className="settings-group settings-group--plain"
                    key={title}
                  >
                    <h4
                      ref={route === "push" ? mobileHeading : undefined}
                      tabIndex={route === "push" ? -1 : undefined}
                    >
                      {title}
                    </h4>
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
                  <section
                    className="settings-group"
                    key={title}
                    onFocusCapture={
                      route === "push"
                        ? (event) => {
                            if (event.target instanceof HTMLElement)
                              mobileControl.current = event.target;
                          }
                        : undefined
                    }
                  >
                    <h4
                      ref={route === "push" ? mobileHeading : undefined}
                      tabIndex={route === "push" ? -1 : undefined}
                    >
                      {title}
                    </h4>
                    {known.map(([key, label]) => {
                      if (key === "desktop" || key === "push")
                        return <div key={key}>{level(key, label)}</div>;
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
      {values && (
        <div className="settings-notification-feedback">
          <div
            className="form-progress"
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            {rowsWithTitles
              .filter((item) => item.status === "pending")
              .map(({ id, title }) => (
                <span key={id}>
                  {ru ? `Сохраняем «${title}»…` : `Saving “${title}”…`}{" "}
                </span>
              ))}
          </div>
          <div role="status" aria-live="polite" aria-atomic="true">
            {rowsWithTitles.map(({ id, title, status }) => {
              if (status === "saved")
                return (
                  <p key={id} data-state="done">
                    {ru ? `Сохранено: ${title}.` : `Saved “${title}”.`}
                  </p>
                );
              if (status === "verified")
                return (
                  <p key={id} data-state="done">
                    {ru
                      ? `Проверили «${title}». Показано значение с сервера.`
                      : `Checked “${title}”. Showing the server’s current setting.`}
                  </p>
                );
              return null;
            })}
          </div>
          {rowsWithTitles
            .filter((item) => item.status === "refused")
            .map(({ id, change, title }) => {
              return (
                <div key={id} role="alert">
                  {ru
                    ? `Не удалось сохранить «${title}».`
                    : `Couldn’t save “${title}”.`}{" "}
                  <button
                    type="button"
                    className="form-action"
                    aria-label={ru ? `Повторить: ${title}` : `Retry: ${title}`}
                    disabled={
                      disabled ||
                      Boolean(pending(change.kind)) ||
                      !available(change.kind)
                    }
                    onClick={() => {
                      beforeRetry?.();
                      save(change);
                    }}
                  >
                    {ru ? "Повторить" : "Retry"}
                  </button>
                </div>
              );
            })}
        </div>
      )}
    </>
  );
}

function notificationGroups(ru: boolean) {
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
  return groups;
}

function notificationTitles(language: EntryLanguage) {
  const titles: Record<string, string> = {};
  for (const [device, rows] of notificationGroups(language === "ru")) {
    for (const [key, title] of rows) {
      const prefix =
        key === "desktop" ||
        key === "desktopThreads" ||
        key === "push" ||
        key === "pushThreads"
          ? `${device} · `
          : "";
      titles[key === "desktopSound" ? "sound" : key] = prefix + title;
    }
  }
  return titles;
}
