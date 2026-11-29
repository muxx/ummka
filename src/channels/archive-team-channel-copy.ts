export const archiveTeamChannelCopy = {
  en: {
    archive: {
      menu: "Archive channel",
      title: (name: string) => `Archive channel “${name}”?`,
      confirm: "Archive",
      sending: "Archiving…",
      unchanged: "The channel is still active.",
      refused: (message: string) =>
        `Couldn’t archive the channel: ${message || "the server refused the request."}`,
    },
    restore: {
      menu: "Restore channel",
      title: (name: string) => `Restore channel “${name}”?`,
      confirm: "Restore",
      sending: "Restoring…",
      unchanged: "The channel is still archived.",
      refused: (message: string) =>
        `Couldn’t restore the channel: ${message || "the server refused the request."}`,
    },
    visible: "New messages and replies will be unavailable in this channel.",
    hidden:
      "The channel will disappear from the list and its messages will be unavailable.",
    archiveOnly: "This channel will be archived.",
    restored: "Members will be able to post in this channel again.",
    offline: "You’re offline.",
    unknown: "Couldn’t confirm whether the channel is archived.",
    checking: "Checking the channel…",
    failed: "Couldn’t check the channel.",
    read: "Check channel",
    missing: "The channel is unavailable. Couldn’t confirm the change.",
    archived: "The channel is archived.",
    close: "Close",
    cancel: "Cancel",
  },
  ru: {
    archive: {
      menu: "Архивировать канал",
      title: (name: string) => `Архивировать канал «${name}»?`,
      confirm: "Архивировать",
      sending: "Архивируем…",
      unchanged: "Канал не в архиве.",
      refused: (message: string) =>
        `Не архивировали канал: ${message || "сервер отказал в записи."}`,
    },
    restore: {
      menu: "Восстановить канал",
      title: (name: string) => `Восстановить канал «${name}»?`,
      confirm: "Восстановить",
      sending: "Восстанавливаем…",
      unchanged: "Канал всё ещё в архиве.",
      refused: (message: string) =>
        `Не восстановили канал: ${message || "сервер отказал в записи."}`,
    },
    visible: "Новые сообщения и ответы в канале будут недоступны.",
    hidden: "Канал исчезнет из списка и станет недоступен для чтения.",
    archiveOnly: "Канал будет архивирован.",
    restored: "Участники снова смогут писать в канал.",
    offline: "Нет связи.",
    unknown: "Неизвестно, в архиве ли канал.",
    checking: "Проверяем канал…",
    failed: "Не удалось проверить канал.",
    read: "Проверить канал",
    missing: "Канал недоступен. Не удалось подтвердить изменение.",
    archived: "Канал в архиве.",
    close: "Закрыть",
    cancel: "Отмена",
  },
} as const;
