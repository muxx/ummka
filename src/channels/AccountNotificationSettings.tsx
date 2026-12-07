import { useEffect, useRef, useState } from "react";
import { isMobile } from "../build-platform";
import { WindowSelect } from "../controls/WindowSelect";
import type { EntryLanguage } from "../entry/language";
import type { OwnNotificationChange } from "../mattermost/channel-notifications";
import { desktopNotificationSound } from "../mattermost/desktop-notification-sound";
import type { ServerPolicy } from "../mattermost/workspace-preferences";
import { notificationCopy } from "./channel-notification-copy";
import { notificationSounds } from "./notification-sounds";
import type { WorkspaceConnection } from "./use-workspace-read";
import { workspaceFailure } from "./workspace-data";

export type NotificationValues = Awaited<
  ReturnType<WorkspaceConnection["readOwnNotificationSettings"]>
>;
// A committed change can outlive its panel. Reopening waits for the same account's result.
const pendingWrites = new WeakMap<object, Promise<NotificationValues>>();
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
  const [read, setRead] = useState<{
      connection: object;
      values?: NotificationValues;
    }>(),
    [failed, fail] = useState(false),
    [attempt, retry] = useState(0);
  const currentRead = useRef<AbortController | null>(null);
  const write = useRef<AbortController | null>(null);
  const [saving, setSaving] = useState(false);
  const [writeResult, setWriteResult] = useState<{
    title: string;
    retry?: OwnNotificationChange;
  }>();
  const values =
    read?.connection === connection ? read.values : confirmed?.get(connection);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry explicitly requests a fresh server read.
  useEffect(() => {
    setWriteResult(undefined);
    setSaving(false);
    if (!online) return;
    const controller = new AbortController();
    currentRead.current = controller;
    async function read() {
      fail(false);
      try {
        const pending = pendingWrites.get(connection);
        if (pending) {
          setSaving(true);
          try {
            await pending;
          } catch {
            /* The fresh read below resolves the server state. */
          }
          if (controller.signal.aborted) return;
          setSaving(false);
        }
        const value = await connection.readOwnNotificationSettings(
          controller.signal,
        );
        if (!controller.signal.aborted) {
          confirmed?.set(connection, value);
          setRead({ connection, values: value });
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        const issue = workspaceFailure(error, "network");
        if (
          issue === "session" ||
          issue === "unauthorized" ||
          issue === "forbidden"
        ) {
          confirmed?.delete(connection);
          setRead({ connection });
        }
        if (issue === "unauthorized" || issue === "session")
          sessionIssue(issue);
        else fail(true);
      } finally {
        if (currentRead.current === controller) currentRead.current = null;
      }
    }
    void read();
    return () => {
      controller.abort();
      write.current?.abort();
      write.current = null;
    };
  }, [connection, confirmed, online, attempt, sessionIssue]);
  async function save(change: OwnNotificationChange, title: string) {
    if (!online || write.current || pendingWrites.has(connection) || !values)
      return;
    if (
      (change.kind === "push" || change.kind === "pushThreads") &&
      delivery?.push !== true
    )
      return;
    currentRead.current?.abort();
    const controller = new AbortController();
    write.current = controller;
    setSaving(true);
    setWriteResult(undefined);
    try {
      const pending = connection.updateOwnNotification(change);
      pendingWrites.set(connection, pending);
      let confirmedValues: NotificationValues;
      try {
        confirmedValues = await pending;
      } finally {
        if (pendingWrites.get(connection) === pending)
          pendingWrites.delete(connection);
      }
      if (controller.signal.aborted) return;
      confirmed?.set(connection, confirmedValues);
      setRead({ connection, values: confirmedValues });
      setWriteResult({ title });
      fail(false);
    } catch (error) {
      if (controller.signal.aborted) return;
      const issue = workspaceFailure(error, "network");
      if (issue === "session" || issue === "unauthorized") {
        confirmed?.delete(connection);
        setRead({ connection });
        sessionIssue(issue);
      } else {
        setWriteResult({ title, retry: change });
      }
    } finally {
      if (write.current === controller) {
        write.current = null;
        setSaving(false);
      }
    }
  }
  const labels = notificationCopy[language];
  const disabled = !online || saving;
  function level(kind: "desktop" | "push", title: string) {
    const value = values?.[kind];
    if (!value) return null;
    const options = Object.entries(labels.levels).map(([value, label]) => ({
      value,
      label,
    }));
    if (!options.some((option) => option.value === value))
      options.push({ value, label: value });
    return (
      <WindowSelect
        label={title}
        value={value}
        options={options}
        disabled={disabled}
        onChange={(value) => {
          if (value === "all" || value === "mention" || value === "none")
            void save({ kind, value }, title);
        }}
      />
    );
  }
  function toggle(
    kind: "desktopThreads" | "pushThreads" | "channel",
    title: string,
  ) {
    if (values?.[kind] === undefined) return null;
    return (
      <label className="settings-check">
        <input
          type="checkbox"
          aria-label={title}
          disabled={disabled}
          checked={values[kind] === (kind === "channel" ? "true" : "all")}
          onChange={(event) =>
            void save({ kind, value: event.target.checked }, title)
          }
        />
        <span>
          <span>{title}</span>
          {kind !== "channel" && (
            <small>
              {ru ? "Даже без упоминания" : "Even without a mention"}
            </small>
          )}
        </span>
      </label>
    );
  }
  function sound(title: string) {
    if (!values) return null;
    const { enabled, melody } = desktopNotificationSound(values, {});
    const options = [
      { value: "Off", label: labels.sounds.off },
      ...notificationSounds.map((value) => ({
        value,
        label: labels.sounds[value],
      })),
    ];
    if (!options.some((option) => option.value === melody))
      options.push({ value: melody, label: melody });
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
              retry((i) => i + 1);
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
          {writeResult &&
            (writeResult.retry ? (
              <div role="alert">
                {ru
                  ? `Не удалось сохранить «${writeResult.title}».`
                  : `Couldn’t save “${writeResult.title}”.`}{" "}
                <button
                  type="button"
                  className="entry-secondary"
                  disabled={disabled}
                  onClick={() => {
                    if (writeResult.retry)
                      void save(writeResult.retry, writeResult.title);
                  }}
                >
                  {ru ? "Повторить" : "Retry"}
                </button>
              </div>
            ) : (
              <p role="status">
                {ru
                  ? `Сохранено: ${writeResult.title}.`
                  : `Saved “${writeResult.title}”.`}
              </p>
            ))}
          {groups.map(([title, rows, route]) => {
            if (route && delivery?.[route] !== true) {
              const disabled = delivery?.[route] === false;
              return (
                <section key={title}>
                  <h4>{title}</h4>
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
              if (key === "desktopThreads")
                return collapsedThreads && values.desktop === "mention";
              if (key === "pushThreads")
                return collapsedThreads && values.push === "mention";
              return true;
            });
            return (
              known.length > 0 && (
                <section key={title}>
                  <h4>{title}</h4>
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
  );
}
