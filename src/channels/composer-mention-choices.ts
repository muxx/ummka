import { marked as markdown, type Token } from "marked";
import type { EntryLanguage } from "../entry/language.ts";
import type { MentionPerson } from "../mattermost/mention-people.ts";
import { lexPostMarkdown } from "../mattermost/post-markdown-lexer.ts";
import { mentionableText } from "../mattermost/post-mentions.ts";
import type { SuggestedMentionGroup } from "./group-mention-audience.ts";
import { insideSourceEmail } from "./mention-email.ts";

// Mattermost usernames and group names are at most 64 characters. A letter,
// digit or underscore before @ belongs to an address, not a mention.
const termPattern =
  /(?<![\p{L}\p{N}\p{M}])[@＠]([\p{L}\p{M}\p{N}._ -]{0,64})$/u;

type MentionTerm = {
  from: number;
  term: string;
  closesMarkup?: true;
  underscore?: { from: number; width: number };
};

function closingMarkup(tokens: Token[], marker: string, before: string) {
  const result: Pick<MentionTerm, "closesMarkup" | "underscore"> = {};
  markdown.walkTokens(tokens, (token) => {
    if (
      (token.type !== "strong" &&
        token.type !== "em" &&
        token.type !== "del" &&
        (token.type !== "link" || token.autolink)) ||
      !token.text.endsWith(marker)
    )
      return;
    result.closesMarkup = true;
    if (
      (token.type === "strong" || token.type === "em") &&
      token.raw.startsWith("_")
    ) {
      // Blockquote and list prefixes are absent from inline tokens. Locate the
      // opening delimiter on its source line, even in a multiline paragraph.
      const lines = token.raw.slice(0, token.raw.indexOf(marker)).split("\n");
      let lineEnd = before.length;
      for (let i = 1; i < lines.length; i++)
        lineEnd = before.lastIndexOf("\n", lineEnd - 1);
      const from = before.lastIndexOf(lines[0], lineEnd - lines[0].length);
      if (from >= 0)
        result.underscore = { from, width: token.type === "em" ? 1 : 2 };
    }
  });
  return result;
}

/** Finds the @ term that ends at the caret in text that Mattermost reads for mentions. */
export function composerMentionTerm(
  message: string,
  caret: number,
): MentionTerm | null {
  const before = message.slice(0, caret);
  const match = termPattern.exec(before);
  if (!match || match[1].startsWith(" ") || match[1].includes("  "))
    return null;
  const from = caret - match[0].length;
  // ASCII letters preserve Markdown email and URL autolinks when the caret
  // is inside their domain. The marker must be absent from the source.
  let caretMark = "ummkacaret";
  while (message.includes(caretMark)) caretMark += "x";
  const marked = before + caretMark + message.slice(caret);
  const tokens = lexPostMarkdown(marked);
  const visible = mentionableText(tokens);
  const position = visible.indexOf(match[0] + caretMark);
  if (
    position === -1 ||
    visible[position - 1] === "_" ||
    insideSourceEmail(tokens, match[0], caretMark)
  )
    return null;
  const result = { from, term: match[1].trimEnd().toLowerCase() };
  return /^[*_~\]]/u.test(message.slice(caret))
    ? { ...result, ...closingMarkup(tokens, caretMark, before) }
    : result;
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
function personMatches(
  person: MentionPerson,
  prefix: string,
  fold = withoutAccents,
) {
  const matches = (value: string, separators: string) =>
    matchesPrefix(fold(value), prefix, separators);
  return (
    matches(person.username, ".-_") ||
    matches(person.remoteUsername, ".-_") ||
    matches(person.nickname, " ") ||
    matches(`${person.firstName} ${person.lastName}`, " ")
  );
}

/** Local Web-style matching can find accented names omitted by SQL autocomplete. */
export function mergeRefinedMembers(
  current: { users: MentionPerson[]; outOfChannel: MentionPerson[] },
  prior: { users: MentionPerson[] },
  term: string,
) {
  const returned = [...current.users, ...current.outOfChannel];
  const folded = withoutAccents(term);
  const local = prior.users.filter(
    (person) =>
      personMatches(person, folded) &&
      !personMatches(person, term, (value) => value) &&
      !returned.some(
        (row) => row.id === person.id || row.username === person.username,
      ),
  );
  return { ...current, users: [...current.users, ...local] };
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
  people?: {
    users: readonly MentionPerson[];
    outOfChannel: readonly MentionPerson[];
  } | null;
  groups?: readonly SuggestedMentionGroup[] | null;
  channelMentions: boolean;
  edited: boolean;
  language: EntryLanguage;
}): MentionChoice[] {
  const profileTerm = withoutAccents(term);
  const keep = (person: MentionPerson) => personMatches(person, profileTerm);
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
  const members = (people?.users ?? [])
    .filter(keep)
    .map(person("members"))
    .sort(byPrefix);
  for (const row of members) named.add(row.handle);
  const outside = (people?.outOfChannel ?? [])
    .filter((row) => keep(row) && !named.has(row.username))
    .map(person("outside"))
    .sort(byPrefix);
  const groupChoices = (groups ?? [])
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
