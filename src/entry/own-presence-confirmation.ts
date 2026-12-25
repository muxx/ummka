import type { OwnPresenceSource } from "../channels/use-own-presence.ts";
import type { OwnPresenceChoice } from "../mattermost/account-presence.ts";

export type PresenceRow = NonNullable<
  ReturnType<OwnPresenceSource["observer"]["get"]>
>;

export const confirmationCopy = {
  en: {
    title: "Turn off automatic replies?",
    changedTitle: "Status already changed",
    keep: "Keep Out of Office",
    warning: (change: string) =>
      `Your status is Out of office and sends automatic replies. ${change} will turn them off.`,
    changed: (status: string) =>
      `Current status is ${status}. Automatic replies are off.`,
    action: (status: string, dnd: boolean) =>
      dnd ? `Turn on “${status}”` : `Change to “${status}”`,
    retry: (action: string) =>
      `Retry: ${action[0].toLowerCase()}${action.slice(1)}`,
    success: (status: string) =>
      `Status is “${status}”. Automatic replies turned off.`,
    until: (time?: string) => (time ? ` until ${time}` : " until turned off"),
    denied:
      "Status did not change: the server refused the request. You remain Out of office.",
    unknown: "It’s unclear whether the status changed.",
    previous: (status: string) => "Your status is still “" + status + "”.",
    offline: "You’re offline. You can change your status when you reconnect.",
    check: "Check",
    checking: "Checking status…",
    quote: (status: string) => `“${status}”`,
  },
  ru: {
    title: "Выключить автоответ?",
    changedTitle: "Статус уже изменился",
    keep: "Оставить «Вне офиса»",
    warning: (change: string) =>
      `Сейчас ваш статус «Вне офиса», и на сообщения уходит автоответ. Статус ${change} его выключит.`,
    changed: (status: string) =>
      `Текущий статус — ${status}. Автоответ уже выключен.`,
    action: (status: string, dnd: boolean) =>
      dnd ? `Включить «${status}»` : `Сменить на «${status}»`,
    retry: (action: string) =>
      `Повторить: ${action[0].toLowerCase()}${action.slice(1)}`,
    success: (status: string) => `Статус «${status}». Автоответ выключен.`,
    until: (time?: string) => (time ? ` до ${time}` : " до отключения"),
    denied: "Статус не сменился: сервер отклонил запрос. Остаётся «Вне офиса».",
    unknown: "Неизвестно, сменился ли статус.",
    previous: (status: string) => "Ваш статус по-прежнему «" + status + "».",
    offline: "Нет связи. Сменить статус можно, когда она вернётся.",
    check: "Проверить",
    checking: "Проверяем статус…",
    quote: (status: string) => `«${status}»`,
  },
} as const;

export function confirmsChoice(row: PresenceRow, choice: OwnPresenceChoice) {
  if (row.status !== choice.status) return false;
  if (choice.status === "offline") return row.manual;
  return (
    choice.status !== "dnd" ||
    row.dndEndTime === Math.floor((choice.dndEndTime ?? 0) / 60) * 60
  );
}
