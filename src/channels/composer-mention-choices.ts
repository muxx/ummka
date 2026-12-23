import { marked as markdown, type Token } from "marked";
import type { EntryLanguage } from "../entry/language.ts";
import { isDeactivated } from "../mattermost/channel-profiles.ts";
import type { MentionPerson } from "../mattermost/mention-people.ts";
import { lexPostMarkdown } from "../mattermost/post-markdown-lexer.ts";
import { mentionableText } from "../mattermost/post-mentions.ts";
import type { SuggestedMentionGroup } from "./group-mention-audience.ts";
import { insideSourceEmail } from "./mention-email.ts";
import { textEmoticons } from "./post-emoticons.ts";

// Mattermost usernames and group names are at most 64 characters. A letter,
// digit or underscore before @ belongs to an address, not a mention.
const termPattern =
  /(?<![\p{L}\p{N}\p{M}])[@＠]([\p{L}\p{M}\p{N}._ -]{0,64})$/u;

type MentionTerm = {
  from: number;
  term: string;
  closesMarkup?: true;
  underscores?: { open: number; close: number; width: number }[];
};

function formattedTerm(
  tokens: Token[],
  marker: string,
  before: string,
  after: string,
) {
  const result: Pick<MentionTerm, "closesMarkup" | "underscores"> = {};
  markdown.walkTokens(tokens, (token) => {
    if (
      token.type !== "em" &&
      token.type !== "strong" &&
      token.type !== "del" &&
      (token.type !== "link" || token.autolink)
    )
      return;
    if (token.text.endsWith(marker) && /^[*_~\]]/u.test(after))
      result.closesMarkup = true;
    if (
      (token.type !== "em" && token.type !== "strong") ||
      !token.raw.startsWith("_")
    )
      return;
    const at = token.raw.indexOf(marker);
    if (at < 0) return;
    // Block containers strip prefixes from inline tokens. Match the first
    // and last token fragments on the corresponding lines of the source.
    const left = token.raw.slice(0, at).split("\n");
    let end = before.length;
    for (let i = 1; i < left.length; i++)
      end = before.lastIndexOf("\n", end - 1);
    const open = before.lastIndexOf(left[0], end - left[0].length);
    const right = token.raw.slice(at + marker.length).split("\n");
    let start = 0;
    for (let i = 1; i < right.length; i++)
      start = after.indexOf("\n", start) + 1;
    const last = right[right.length - 1];
    const part = after.indexOf(last, start);
    if (open < 0 || part < 0) return;
    const width = token.type === "em" ? 1 : 2;
    result.underscores ??= [];
    result.underscores.push({
      open,
      close: part + last.length - width,
      width,
    });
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
  return checkedTerm(message, caret, match[0], match[1], true);
}

/** A single tilde starts a channel link at a word boundary in authored Markdown. */
export function composerChannelTerm(
  message: string,
  caret: number,
): MentionTerm | null {
  const match = /(?:^|[^\p{L}\p{M}\p{N}\\/~])(~((?:[^\s~][^~\r\n]*)?))$/u.exec(
    message.slice(0, caret),
  );
  // A later emoji trigger starts its own suggestion list.
  if (!match || /\s:/u.test(match[2])) return null;
  return checkedTerm(message, caret, match[1], match[2], false);
}

/** Emoji names also follow the reaction prefix at the very start of a draft. */
export function composerEmojiTerm(message: string, caret: number) {
  const match = /(?:^|\s|^[+-])(:([a-z0-9_+-]{2,}))$/i.exec(
    message.slice(0, caret),
  );
  if (!match) return null;
  if (
    !/^[+-]:/.test(match[0]) &&
    textEmoticons(match[1], "", "", () => "convert").some(
      ({ start, end }) => start === 0 && end === match[1].length,
    )
  )
    return null;
  const token = checkedTerm(message, caret, match[1], match[2], false);
  // Mattermost searches custom emoji using a case-sensitive LIKE.
  return token && { from: token.from, term: match[2] };
}

function checkedTerm(
  message: string,
  caret: number,
  token: string,
  query: string,
  person: boolean,
): MentionTerm | null {
  const before = message.slice(0, caret);
  const from = caret - token.length;
  // ASCII letters preserve Markdown email and URL autolinks when the caret
  // is inside their domain. The marker must be absent from the source.
  let caretMark = "ummkacaret";
  while (message.includes(caretMark)) caretMark += "x";
  const marked = before + caretMark + message.slice(caret);
  const tokens = lexPostMarkdown(marked);
  const visible = mentionableText(tokens);
  const position = visible.indexOf(token + caretMark);
  if (
    position === -1 ||
    visible[position - 1] === "_" ||
    (person && insideSourceEmail(tokens, token, caretMark))
  )
    return null;
  return {
    from,
    term: query.trimEnd().toLowerCase(),
    ...formattedTerm(tokens, caretMark, before, message.slice(caret)),
  };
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
  serverMatchedPeople = false,
  authors,
  viewed,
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
  /** These rows belong to the exact invite query and were matched by the server. */
  serverMatchedPeople?: boolean;
  authors?: ReadonlyMap<string, number>;
  viewed?: ReadonlyMap<string, number>;
  groups?: readonly SuggestedMentionGroup[] | null;
  channelMentions: boolean;
  edited: boolean;
  language: EntryLanguage;
}): MentionChoice[] {
  const profileTerm = withoutAccents(term);
  const keep = (person: MentionPerson) =>
    !isDeactivated(person) &&
    (serverMatchedPeople || personMatches(person, profileTerm));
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
  function orderPeople(a: MentionChoice, b: MentionChoice) {
    if (serverMatchedPeople || a.kind !== "person" || b.kind !== "person")
      return byPrefix(a, b);
    const order = (row: typeof a) =>
      row.handle === term ? -1 : (authors?.get(row.person.id) ?? Infinity);
    return (
      order(a) - order(b) ||
      byPrefix(a, b) ||
      (viewed?.get(b.person.id) ?? 0) - (viewed?.get(a.person.id) ?? 0) ||
      a.handle.localeCompare(b.handle, language)
    );
  }
  const named = new Set<string>();
  const members = (people?.users ?? [])
    .filter(keep)
    .map(person("members"))
    .sort(orderPeople);
  for (const row of members) named.add(row.handle);
  const outside = (people?.outOfChannel ?? [])
    .filter((row) => keep(row) && !named.has(row.username))
    .map(person("outside"))
    .sort(orderPeople);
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
