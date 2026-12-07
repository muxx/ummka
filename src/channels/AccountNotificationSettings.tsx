import { useEffect, useState } from "react";
import type { EntryLanguage } from "../entry/language";
import type { ServerPolicy } from "../mattermost/workspace-preferences";
import type { WorkspaceConnection } from "./use-workspace-read";
import { workspaceFailure } from "./workspace-data";

export type NotificationValues = Awaited<
  ReturnType<WorkspaceConnection["readOwnNotificationSettings"]>
>;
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
  connection: Pick<WorkspaceConnection, "readOwnNotificationSettings">;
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
  const values =
    read?.connection === connection ? read.values : confirmed?.get(connection);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry explicitly requests a fresh server read.
  useEffect(() => {
    if (!online) return;
    const controller = new AbortController();
    async function read() {
      fail(false);
      try {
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
      }
    }
    void read();
    return () => controller.abort();
  }, [connection, confirmed, online, attempt, sessionIssue]);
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
      ru ? "Компьютер" : "Desktop",
      [
        ["desktop", ru ? "Уведомлять о" : "Notify me about"],
        ["desktopSound", ru ? "Звук" : "Sound"],
        ["desktopNotificationSound", ru ? "Мелодия" : "Notification sound"],
        [
          "desktopThreads",
          ru ? "Ответы в отслеживаемых тредах" : "Followed thread replies",
        ],
      ],
    ],
    [
      ru ? "Телефон" : "Mobile",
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
  return (
    <div className="settings-fields">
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
              ? "Текущие настройки аккаунта на сервере."
              : "Current settings for your server account."}
          </p>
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
              if (values[key] === undefined) return false;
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
                  <dl className="settings-values">
                    {known.map(([key, label]) => (
                      <div key={key}>
                        <dt>{label}</dt>
                        <dd>
                          {(key !== "mentionKeys" &&
                          key !== "desktopNotificationSound" &&
                          Object.hasOwn(names, values[key] ?? "")
                            ? names[values[key] ?? ""]
                            : values[key]) || "—"}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              )
            );
          })}
        </>
      )}
    </div>
  );
}
