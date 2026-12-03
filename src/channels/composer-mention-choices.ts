import type { EntryLanguage } from "../entry/language.ts";
import type { MentionPerson } from "../mattermost/mention-people.ts";
import { lexPostMarkdown } from "../mattermost/post-markdown-lexer.ts";
import { mentionableText } from "../mattermost/post-mentions.ts";
import type { SuggestedMentionGroup } from "./group-mention-audience.ts";
import { insideSourceEmail } from "./mention-email.ts";

// Mattermost usernames and group names are at most 64 characters. A letter,
// digit or underscore before @ belongs to an address, not a mention.
const termPattern = /(?<![\p{L}\p{N}_])[@＠]([\p{L}\p{M}\p{N}._ -]{0,64})$/u;

type MentionTerm = { from: number; term: string };

/** Finds the @ term that ends at the caret in text that Mattermost reads for mentions. */
export function composerMentionTerm(
  message: string,
  caret: number,
): MentionTerm | null {
  const before = message.slice(0, caret);
  const match = termPattern.exec(before);
  if (!match || match[1] !== match[1].trim()) return null;
  const from = caret - match[0].length;
  // ASCII letters preserve Markdown email and URL autolinks when the caret
  // is inside their domain. The marker must be absent from the source.
  let caretMark = "ummkacaret";
  while (message.includes(caretMark)) caretMark += "x";
  const marked = before + caretMark + message.slice(caret);
  const tokens = lexPostMarkdown(marked);
  if (
    !mentionableText(tokens).includes(match[0] + caretMark) ||
    insideSourceEmail(tokens, match[0], caretMark)
  )
    return null;
  return { from, term: match[1].toLowerCase() };
}

const specialMentions = ["here", "channel", "all"] as const;
type SpecialMention = (typeof specialMentions)[number];
export type MentionSection = "members" | "groups" | "special" | "outside";

export type MentionChoice =
  | {
      kind: "person";
      section: "members" | "outside";
      handle: string;
      name: string;
      person: MentionPerson;
    }
  | {
      kind: "group";
      section: "groups";
      handle: string;
      name: string;
      id: string;
    }
  | {
      kind: "special";
      section: "special";
      handle: SpecialMention;
      name: string;
    };

export const mentionChoiceCopy = {
  en: {
    sections: {
      members: "Channel members",
      groups: "Groups",
      special: "Special mentions",
      outside: "Not in channel",
    },
    special: {
      here: "Notifies everyone online in the channel",
      channel: "Notifies everyone in the channel",
      all: "Notifies everyone in the channel",
    },
    editedSpecial: {
      here: "Everyone online in the channel",
      channel: "Everyone in the channel",
      all: "Everyone in the channel",
    },
  },
  ru: {
    sections: {
      members: "В канале",
      groups: "Группы",
      special: "Специальные упоминания",
      outside: "Вне канала",
    },
    special: {
      here: "Уведомит тех, кто в сети",
      channel: "Уведомит весь канал",
      all: "Уведомит весь канал",
    },
    // A saved edit doesn't notify anyone, so the purpose stays neutral.
    editedSpecial: {
      here: "Те, кто в сети",
      channel: "Весь канал",
      all: "Весь канал",
    },
  },
} satisfies Record<EntryLanguage, unknown>;

function matchesPrefix(text: string, term: string, separators: string) {
  const value = text.toLowerCase();
  if (value.startsWith(term)) return true;
  for (const separator of separators) {
    if (value.includes(separator + term)) return true;
    if (term.startsWith(separator) && value.includes(term)) return true;
  }
  return false;
}

// The Web client strips these combining accents when comparing person profiles.
function withoutAccents(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/gu, "");
}

/** Web searches handles from each dot, hyphen or underscore, and names by word. */
function personMatches(person: MentionPerson, prefix: string) {
  const matches = (value: string, separators: string) =>
    matchesPrefix(withoutAccents(value), prefix, separators);
  return (
    matches(person.username, ".-_") ||
    matches(person.remoteUsername, ".-_") ||
    matches(person.nickname, " ") ||
    matches(`${person.firstName} ${person.lastName}`, " ")
  );
}

function groupMatches(group: SuggestedMentionGroup, term: string) {
  return (
    matchesPrefix(group.name, term, ".-_") ||
    matchesPrefix(group.displayName, term, " ")
  );
}

export function mentionPersonName(person: MentionPerson) {
  const full = `${person.firstName} ${person.lastName}`.trim();
  const nickname = person.nickname.trim();
  return [full, nickname && `(${nickname})`].filter(Boolean).join(" ");
}

/** The name behind the avatar initials while the picture loads. */
export function mentionAvatarName(person: MentionPerson) {
  const full = `${person.firstName} ${person.lastName}`.trim();
  return full || person.nickname.trim() || person.username;
}

type Answer<T> = { term: string; rows: T };

/**
 * Builds the @ list in a fixed section order. Rows read for an earlier term
 * stay visible only while they still match the current term.
 */
export function composerMentionChoices({
  term,
  people,
  groups,
  channelMentions,
  edited,
  language,
}: {
  term: string;
  people?: Answer<{
    users: readonly MentionPerson[];
    outOfChannel: readonly MentionPerson[];
  }> | null;
  groups?: Answer<readonly SuggestedMentionGroup[]> | null;
  channelMentions: boolean;
  edited: boolean;
  language: EntryLanguage;
}): MentionChoice[] {
  const exact = people?.term === term;
  const profileTerm = withoutAccents(term);
  const keep = (person: MentionPerson) =>
    exact || personMatches(person, profileTerm);
  const person =
    (section: "members" | "outside") =>
    (row: MentionPerson): MentionChoice => ({
      kind: "person",
      section,
      handle: row.username,
      name: mentionPersonName(row),
      person: row,
    });
  const handleRank = (handle: string) => {
    if (handle === term) return 0;
    return handle.startsWith(term) ? 1 : 2;
  };
  const byPrefix = (left: MentionChoice, right: MentionChoice) =>
    handleRank(left.handle) - handleRank(right.handle);
  const named = new Set<string>();
  const members = (people?.rows.users ?? [])
    .filter(keep)
    .map(person("members"))
    .sort(byPrefix);
  for (const row of members) named.add(row.handle);
  const outside = (people?.rows.outOfChannel ?? [])
    .filter((row) => keep(row) && !named.has(row.username))
    .map(person("outside"))
    .sort(byPrefix);
  const groupChoices = (groups?.rows ?? [])
    .filter((group) => groupMatches(group, term))
    .sort((a, b) => a.name.localeCompare(b.name, "en"))
    .map(
      (group): MentionChoice => ({
        kind: "group",
        section: "groups",
        handle: group.name,
        name: group.displayName,
        id: group.id,
      }),
    )
    .sort(byPrefix)
    .slice(0, 25);
  const copy = mentionChoiceCopy[language];
  const purpose = edited ? copy.editedSpecial : copy.special;
  const special = channelMentions
    ? specialMentions
        .filter((handle) => handle.startsWith(term))
        .map(
          (handle): MentionChoice => ({
            kind: "special",
            section: "special",
            handle,
            name: purpose[handle],
          }),
        )
    : [];
  return [...members, ...groupChoices, ...special, ...outside];
}
