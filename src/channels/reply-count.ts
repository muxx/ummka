import type { EntryLanguage } from "../entry/language.ts";

const labels = {
  en: { one: "reply", few: "replies", other: "replies" },
  ru: { one: "ответ", few: "ответа", other: "ответов" },
};
const plurals = {
  en: new Intl.PluralRules("en"),
  ru: new Intl.PluralRules("ru"),
};

export function formatReplyCount(count: number, locale: EntryLanguage) {
  const form = plurals[locale].select(count);
  return `${count} ${labels[locale][form === "one" || form === "few" ? form : "other"]}`;
}
