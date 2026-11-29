export const editTeamChannelCopy = {
  en: {
    edit: "Edit channel",
    save: "Save",
    fixedAddress: "The main channel keeps its address.",
    offline: "You’re offline. You can save when you reconnect.",
    sending: "Saving…",
    refused: (message: string) =>
      `Couldn’t save: ${message || "the server refused the request."}`,
    unknown: "Couldn’t confirm whether the changes were saved.",
    checking: "Checking the channel…",
    refreshFailed: "Changes were saved. Couldn’t refresh the channel.",
    verifyFailed: "Couldn’t check the changes.",
    conflict: "The server has different values.",
    current: (value: string) =>
      value
        ? `Currently on the server: “${value}”`
        : "Currently on the server: the field is empty",
    again: "Save again",
    verify: "Check",
    refresh: "Refresh channel",
    unavailable: "Editing this channel is no longer available.",
  },
  ru: {
    edit: "Редактировать канал",
    save: "Сохранить",
    fixedAddress: "Адрес основного канала сохраняется.",
    offline: "Нет связи. Сохранить можно, когда она вернётся.",
    sending: "Сохраняем…",
    refused: (message: string) =>
      `Не сохранили: ${message || "сервер отказал в записи."}`,
    unknown: "Неизвестно, сохранились ли изменения.",
    checking: "Проверяем канал…",
    refreshFailed: "Изменения сохранились. Не удалось обновить данные канала.",
    verifyFailed: "Не удалось проверить изменения.",
    conflict: "На сервере остались другие значения.",
    current: (value: string) =>
      "Сейчас на сервере: " + (value ? `«${value}»` : "поле пустое"),
    again: "Сохранить снова",
    verify: "Проверить",
    refresh: "Обновить канал",
    unavailable: "Редактирование канала больше недоступно.",
  },
} as const;
