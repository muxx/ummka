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
    checked: (applied: number, declined: number, unknown: number) =>
      [
        applied ? `Actions applied: ${applied}.` : "",
        declined ? `Actions not applied: ${declined}.` : "",
        unknown ? `Unconfirmed: ${unknown}.` : "",
      ]
        .filter(Boolean)
        .join(" "),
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
    checked: (applied: number, declined: number, unknown: number) =>
      [
        applied ? `Применено действий: ${applied}.` : "",
        declined ? `Не применено: ${declined}.` : "",
        unknown ? `Не подтверждено: ${unknown}.` : "",
      ]
        .filter(Boolean)
        .join(" "),
  },
};
