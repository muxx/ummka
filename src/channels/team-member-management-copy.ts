import { channelMemberManagementCopy } from "./channel-member-management-copy.ts";

export const teamMemberManagementCopy = {
  en: {
    ...channelMemberManagementCopy.en,
    promote: "Make team admin",
    demote: "Remove team admin role",
    remove: "Remove from team",
    removeQuestion: "Remove from team?",
    roleChanged: "Team role updated.",
    removed: "Member removed from the team.",
    departed: "This person is no longer in the team.",
    hidden: "Mattermost did not confirm the result.",
    checkActions: "Check actions",
    checked: (confirmed: number, unknown: number) =>
      unknown
        ? `Checked: ${confirmed}. Unconfirmed: ${unknown}.`
        : `Actions checked: ${confirmed}.`,
  },
  ru: {
    ...channelMemberManagementCopy.ru,
    promote: "Сделать администратором команды",
    remove: "Удалить из команды",
    removeQuestion: "Удалить из команды?",
    roleChanged: "Роль обновлена.",
    removed: "Участник удалён.",
    departed: "Этого участника уже нет в команде.",
    hidden: "Mattermost не подтвердил результат.",
    checkActions: "Проверить действия",
    checked: (confirmed: number, unknown: number) =>
      unknown
        ? `Проверено: ${confirmed}. Не подтверждено: ${unknown}.`
        : `Проверено действий: ${confirmed}.`,
  },
};
