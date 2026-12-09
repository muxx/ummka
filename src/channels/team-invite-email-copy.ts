export const teamInviteEmailCopy = {
  en: {
    invite: "Invite",
    placeholder: "Name, @username or email address",
    prompt: "Find people outside the team or enter an email address.",
    email: "Email invitation",
    disabled: "Email invitations are turned off on this server.",
    sending: "Sending…",
    accepted: "Accepted by server",
    refused: "Couldn’t send",
    unconfirmed: "Result unconfirmed",
    retryRefused: "Resend refused. An earlier attempt is still unconfirmed",
    outcome: (accepted: number, failed: number, unchecked: number) =>
      `Accepted: ${accepted}. Failed: ${failed}. Unconfirmed: ${unchecked}.`,
    refusedResends: (count: number) => `Refused resends: ${count}.`,
    closeReceipt: (accepted: number, failed: number) =>
      `Email invitations accepted: ${accepted}. Failed: ${failed}.`,
    completed: (members: number, emails: number) =>
      `Added to the team: ${members}. Invitations accepted: ${emails}.`,
    outstanding: (count: number) =>
      `Unconfirmed invitations: ${count}. Emails may have been sent.`,
    resendTitle: "Send another invitation?",
    resendNote:
      "The server may have sent the first email. Sending again can create a duplicate.",
    decline: "Don’t send",
    resend: "Send again",
  },
  ru: {
    invite: "Пригласить",
    placeholder: "Имя, @имя или адрес почты",
    prompt: "Найдите людей вне команды или введите адрес почты.",
    email: "Приглашение по почте",
    disabled: "На сервере отключены почтовые приглашения.",
    sending: "Отправляем…",
    accepted: "Принято сервером",
    refused: "Не удалось отправить",
    unconfirmed: "Результат не подтверждён",
    retryRefused: "Повтор отклонён. Ранее письмо могло уйти",
    outcome: (accepted: number, failed: number, unchecked: number) =>
      `Принято: ${accepted}. Не удалось: ${failed}. Не подтверждено: ${unchecked}.`,
    refusedResends: (count: number) => `Отклонено повторов: ${count}.`,
    closeReceipt: (accepted: number, failed: number) =>
      `Принято почтовых приглашений: ${accepted}. Не удалось отправить: ${failed}.`,
    completed: (members: number, emails: number) =>
      `Добавлено в команду: ${members}. Принято приглашений: ${emails}.`,
    outstanding: (count: number) =>
      `Не подтверждено приглашений: ${count}. Письма могли быть отправлены.`,
    resendTitle: "Отправить письмо ещё раз?",
    resendNote:
      "Сервер мог уже отправить письмо. Повтор может создать дубликат.",
    decline: "Не отправлять",
    resend: "Отправить ещё раз",
  },
};
