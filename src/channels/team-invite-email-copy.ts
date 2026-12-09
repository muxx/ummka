export const teamInviteEmailCopy = {
  en: {
    invite: "Invite",
    placeholder: "Name, @username or email address",
    prompt: "Find people outside the team or enter an email address.",
    email: "Email invitation",
    sending: "Sending…",
    sent: "Invitation sent",
    refused: "Couldn’t send",
    unconfirmed: "Result unconfirmed",
    outcome: (sent: number, failed: number, unchecked: number) =>
      `Sent: ${sent}. Failed: ${failed}. Unconfirmed: ${unchecked}.`,
    completed: (members: number, emails: number) =>
      `Added to the team: ${members}. Invitations sent: ${emails}.`,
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
    sending: "Отправляем…",
    sent: "Письмо отправлено",
    refused: "Не удалось отправить",
    unconfirmed: "Результат не подтверждён",
    outcome: (sent: number, failed: number, unchecked: number) =>
      `Отправлено: ${sent}. Не удалось: ${failed}. Не подтверждено: ${unchecked}.`,
    completed: (members: number, emails: number) =>
      `Добавлено в команду: ${members}. Отправлено приглашений: ${emails}.`,
    outstanding: (count: number) =>
      `Не подтверждено приглашений: ${count}. Письма могли быть отправлены.`,
    resendTitle: "Отправить письмо ещё раз?",
    resendNote:
      "Сервер мог уже отправить письмо. Повтор может создать дубликат.",
    decline: "Не отправлять",
    resend: "Отправить ещё раз",
  },
};
