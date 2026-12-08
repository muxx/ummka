const en = {
  edit: "Edit",
  remove: "Delete",
  history: "Edit history",
  editing: "Editing",
  editField: "Edit message",
  quiet: "People mentioned in an edit won’t be notified.",
  cancel: "Cancel",
  close: "Close",
  back: "Back",
  unavailableTitle: "Message unavailable",
  save: "Save",
  saveMine: "Save my text",
  saving: "Saving…",
  deleting: "Deleting…",
  removed: "Message deleted.",
  saved: "Changes saved.",
  wait: "Wait for the save to finish.",
  unavailable:
    "Message unavailable. It was deleted or you no longer have access.",
  deleted: "Message deleted",
  alreadyDeleted: "The message was deleted in another window.",
  changed:
    "The message was edited in another window. Saving will replace that text with yours.",
  onServer: "On the server now",
  check: "Check",
  checking: "Checking…",
  update: "Refresh",
  incomplete: "The outcome hasn’t been confirmed yet.",
  unknownEdit: "Edit unconfirmed",
  unknownDelete: "Deletion unconfirmed",
  localEdit: "Edited. This device didn’t update.",
  localDelete: "Deleted. This device didn’t update.",
  checkFailed: "Couldn’t check the message. Check your connection.",
  editRefused:
    "Couldn’t save. The server refused the edit. Your text is still here.",
  emptyDenied:
    "An empty message can only be saved if you have permission to delete it.",
  editPermission:
    "Couldn’t save. You no longer have permission to edit this message. Your text is still here.",
  deletePermission: "You no longer have permission to delete this message.",
  editExpired:
    "Couldn’t save. The edit window has expired. Your text is still here.",
  editOffline: "Couldn’t save. You’re offline. Your text is still here.",
  kept: "The edit wasn’t saved. Your text is still here.",
  deleteRefused:
    "Couldn’t delete. The server refused the request. The message is still in the conversation.",
  deleteOffline:
    "Couldn’t delete. You’re offline. The message is still in the conversation.",
  keptDelete: "The message is still there.",
  changedDelete: "The message is still there, and it has changed.",
  deletePost: "Delete message?",
  deleteReply: "Delete reply?",
  draftWillGo: "The reply draft in this thread will also be deleted.",
  checkingReplyCount: "Checking how many replies will be deleted…",
  replyCountUnavailable: "Couldn’t confirm how many replies will be deleted.",
  repliesWillGo: (count: string) =>
    `${count} in the thread will be deleted with it.`,
  loadingHistory: "Loading edit history…",
  historyOffline: "Couldn’t load edit history. Check your connection.",
  historyRefused: "Couldn’t load edit history. The server refused the request.",
  currentVersion: "Current · edited",
  retry: "Retry",
  file: "Attachment",
  editLimit: (span: string) => `You can edit for ${span} after posting.`,
};
const ru: typeof en = {
  edit: "Редактировать",
  remove: "Удалить",
  history: "История правок",
  editing: "Редактирование",
  editField: "Редактировать сообщение",
  quiet: "Упомянутые в правке не получат уведомления.",
  cancel: "Отмена",
  close: "Закрыть",
  back: "Назад",
  unavailableTitle: "Сообщение недоступно",
  save: "Сохранить",
  saveMine: "Сохранить мой текст",
  saving: "Сохраняем…",
  deleting: "Удаляем…",
  removed: "Сообщение удалено.",
  saved: "Изменения сохранены.",
  wait: "Дождитесь ответа на сохранение.",
  unavailable: "Сообщение недоступно: удалено или нет доступа",
  deleted: "Сообщение удалено",
  alreadyDeleted: "Сообщение уже удалили в другом окне.",
  changed:
    "Сообщение изменили в другом окне. «Сохранить» заменит тот текст вашим.",
  onServer: "Сейчас на сервере",
  check: "Проверить",
  checking: "Проверяем…",
  update: "Обновить",
  incomplete: "Исход ещё не подтверждён",
  unknownEdit: "Изменение не подтверждено",
  unknownDelete: "Удаление не подтверждено",
  localEdit: "Изменено. На устройстве не обновилось",
  localDelete: "Удалено. На устройстве не обновилось",
  checkFailed: "Не удалось проверить: нет связи.",
  editRefused: "Не сохранили: сервер отказал. Текст остался в поле.",
  emptyDenied: "Пустое сообщение не сохранить без права удаления.",
  editPermission: "Не сохранили: нет права на правку. Текст остался в поле.",
  deletePermission: "У вас больше нет права удалять это сообщение.",
  editExpired: "Не сохранили: срок правки истёк. Текст остался в поле.",
  editOffline: "Не сохранили: нет связи. Текст остался в поле.",
  kept: "Изменение не сохранилось. Текст остался в поле.",
  deleteRefused: "Не удалили: сервер отказал. Сообщение осталось в ленте.",
  deleteOffline: "Не удалили: нет связи. Сообщение осталось в ленте.",
  keptDelete: "Сообщение на месте",
  changedDelete: "Сообщение на месте, его изменили",
  deletePost: "Удалить сообщение?",
  deleteReply: "Удалить ответ?",
  draftWillGo: "Черновик ответа в этом треде тоже пропадёт.",
  checkingReplyCount: "Проверяем, сколько ответов удалится…",
  replyCountUnavailable: "Не удалось проверить, сколько ответов удалится.",
  repliesWillGo: (count) => `${count} в треде удалятся вместе с ним.`,
  loadingHistory: "Загружаем историю правок…",
  historyOffline: "История правок не загрузилась: нет связи.",
  historyRefused: "История правок не загрузилась: сервер отказал.",
  currentVersion: "Сейчас · изменено",
  retry: "Повторить",
  file: "Вложение",
  editLimit: (span) => `Править можно ${span} после отправки`,
};
export const ownPublishedPostCopy = { en, ru };

export function postEditLimitLabel(
  locale: keyof typeof ownPublishedPostCopy,
  value: string,
) {
  const amount = BigInt(value);
  const [unit, divisor] =
    amount % 3600n === 0n && amount !== 0n
      ? (["hour", 3600n] as const)
      : amount % 60n === 0n && amount !== 0n
        ? (["minute", 60n] as const)
        : (["second", 1n] as const);
  const words = new Intl.NumberFormat(locale, {
    style: "unit",
    unit,
    unitDisplay: "long",
  });
  return ownPublishedPostCopy[locale].editLimit(words.format(amount / divisor));
}
