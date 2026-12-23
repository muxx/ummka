import { expect, test } from "vitest";
import {
  composerChannelTerm,
  composerMentionChoices,
  composerMentionTerm,
  mentionAvatarName,
  mentionPersonName,
} from "./composer-mention-choices.ts";

const person = (
  id: string,
  username: string,
  names: { firstName?: string; lastName?: string; nickname?: string } = {},
) => ({
  id: id.repeat(26),
  username,
  firstName: names.firstName ?? "",
  lastName: names.lastName ?? "",
  nickname: names.nickname ?? "",
  remoteUsername: "",
});
const alice = person("a", "alice", { firstName: "Алиса", lastName: "Лидделл" });
const bob = person("b", "bob", { nickname: "Боб" });
const design = { id: "d".repeat(26), name: "design", displayName: "Дизайн" };
const docs = { id: "e".repeat(26), name: "docs", displayName: "Документация" };

test.each([
  ["@", 1, { from: 0, term: "" }],
  ["＠Анна Се", 8, { from: 0, term: "анна се" }],
  ["@A\u0301l", 4, { from: 0, term: "a\u0301l" }],
  ["Привет @Anna Se", 15, { from: 7, term: "anna se" }],
  ["Привет, @", 9, { from: 8, term: "" }],
  ["Привет @Al и пока", 10, { from: 7, term: "al" }],
  ["@al ", 4, { from: 0, term: "al" }],
  ["(@al", 4, { from: 1, term: "al" }],
  ["**@al", 5, { from: 2, term: "al" }],
  ["**@user.name**", 8, { from: 2, term: "user." }],
  ["@@al", 4, { from: 1, term: "al" }],
  ["первая\n@ли", 10, { from: 7, term: "ли" }],
  ["@first.last-name_x", 18, { from: 0, term: "first.last-name_x" }],
])("finds the @ term before the caret in %j", (message, caret, expected) => {
  expect(composerMentionTerm(message, caret)).toEqual(expected);
});

test.each([
  ["mail@al", 7],
  ["first+@he.re", 9],
  ["first!@he.re", 9],
  ["first!@he.рф", 9],
  ["**First!**@he.рф", 13],
  ["почта+@私。例え", 8],
  ['"inside @he.re"@пример.рф', 11],
  ["first!@he&#46;re", 9],
  [String.raw`first!@he\.re`, 9],
  ['"two words"@he&#46;re', 14],
  [String.raw`"two words"@he\.re`, 14],
  ["&quot;inside @he.re&quot;@example&#46;org", 16],
  ["first&#33;@he.re", 13],
  ['"two words"@he.re', 14],
  ['"inside @he.re"@example.org', 11],
  ['"inside @he.re"@**example.org**', 11],
  ['"inside **@he.re**"@example.org', 13],
  ['> "inside @he.re"@_example.org_', 13],
  ['| a | b |\n|---|---|\n| "inside @he.re"@**example.org** | b |', 33],
  ["first!@[127.0.0.1]", 7],
  ["last-@example.org", 8],
  ["<name+@he.re>", 9],
  ["путь_@al", 8],
  ["@ al", 4],
  ["`@al`", 4],
  ["```\n@al", 7],
  ["    @al", 7],
  ["<https://example.com/@al>", 24],
  ["@al", 0],
  [`@${"a".repeat(65)}`, 66],
])("does not intercept %j at %i", (message, caret) => {
  expect(composerMentionTerm(message, caret)).toBeNull();
});

test("orders non-empty sections and lets channel mentions follow permission and prefix", () => {
  const choices = composerMentionChoices({
    term: "",
    people: { users: [alice], outOfChannel: [bob, alice] },
    groups: [docs, design],
    channelMentions: true,
    edited: false,
    language: "ru",
  });
  const rows = choices.map(({ section, handle, name }) => [
    section,
    handle,
    name,
  ]);
  expect(rows).toEqual([
    ["members", "alice", "Алиса Лидделл"],
    ["groups", "design", "Дизайн"],
    ["groups", "docs", "Документация"],
    ["special", "here", "Уведомит тех, кто в сети"],
    ["special", "channel", "Уведомит весь канал"],
    ["special", "all", "Уведомит весь канал"],
    ["outside", "bob", "(Боб)"],
  ]);

  const narrowed = composerMentionChoices({
    term: "ch",
    people: null,
    groups: null,
    channelMentions: true,
    edited: true,
    language: "en",
  });
  expect(narrowed).toEqual([
    {
      kind: "special",
      section: "special",
      handle: "channel",
      name: "Everyone in the channel",
    },
  ]);
  expect(
    composerMentionChoices({
      term: "",
      people: null,
      groups: null,
      channelMentions: false,
      edited: false,
      language: "ru",
    }),
  ).toEqual([]);
});

test("rows read for an earlier term stay only while they still match", () => {
  const people = {
    users: [alice, bob],
    outOfChannel: [],
  };
  const groups = [design, docs];
  const shown = (term: string) =>
    composerMentionChoices({
      term,
      people,
      groups,
      channelMentions: false,
      edited: false,
      language: "ru",
    }).map(({ handle }) => handle);
  expect(shown("ал")).toEqual(["alice"]);
  expect(shown("лид")).toEqual(["alice"]);
  expect(shown("бо")).toEqual(["bob"]);
  expect(shown("док")).toEqual(["docs"]);
  expect(shown("zz")).toEqual([]);
});

test("orders full and prefix matches before segment matches inside each section", () => {
  const handles = ["aa-alex", "alexander", "alex"];
  const choices = composerMentionChoices({
    term: "alex",
    people: {
      users: [],
      outOfChannel: handles.map((name) => person(name, name)),
    },
    groups: handles.map((name) => ({ ...design, name })),
    channelMentions: true,
    edited: false,
    language: "en",
  });
  const expected = ["alex", "alexander", "aa-alex"];
  expect(
    choices.filter((row) => row.section === "groups").map((row) => row.handle),
  ).toEqual(expected);
  expect(
    choices.filter((row) => row.section === "outside").map((row) => row.handle),
  ).toEqual(expected);
});

test("a person is named by full name and nickname", () => {
  expect(mentionPersonName(alice)).toBe("Алиса Лидделл");
  const carol = person("c", "carol", { firstName: "Кэрол", nickname: "К" });
  expect(mentionPersonName(carol)).toBe("Кэрол (К)");
  expect(mentionPersonName(person("d", "dan"))).toBe("");
  expect(mentionAvatarName(alice)).toBe("Алиса Лидделл");
  expect(mentionAvatarName(bob)).toBe("Боб");
  expect(mentionAvatarName(person("d", "dan"))).toBe("dan");
});

test.each(["engineering", "-engineering", "tools", "ws", "delivery"])(
  "matches group handle segments and display names for %s",
  (term) => {
    const group = {
      ...design,
      name: "release-engineering.tools_ws",
      displayName: "Delivery",
    };
    expect(
      composerMentionChoices({
        term,
        groups: [group],
        channelMentions: false,
        edited: false,
        language: "en",
      }).map((row) => row.handle),
    ).toEqual([group.name]);
  },
);

test.each([
  "~~dev",
  "word~dev",
  "https://example.test/~dev",
  String.raw`\~dev`,
  "～～dev",
  "`~dev`",
  "[label](~dev)",
  "~~~\n~dev\n~~~",
])("channel completion ignores Markdown and literals in %s", (text) => {
  const at = text.indexOf("dev") + 3;
  expect(composerChannelTerm(text, at)).toBeNull();
});

test.each([true, false])(
  "omits deactivated people inside and outside, including invites (%s)",
  (serverMatchedPeople) => {
    const people = {
      users: [{ ...alice, deleteAt: 22 }, bob],
      outOfChannel: [{ ...person("d", "dan"), deleteAt: 2 }],
    };
    expect(
      composerMentionChoices({
        people,
        serverMatchedPeople,
        term: "",
        language: "en",
        channelMentions: false,
        edited: false,
      }).map((c) => c.handle),
    ).toEqual(["bob"]);
  },
);

test("orders people inside their sections by exact login, authors, prefix, DM views and login", () => {
  const users = [
    person("t", "albert"),
    person("v", "alvin"),
    person("f", "fred", { firstName: "Alan" }),
    person("l", "leon", { nickname: "Al" }),
    alice,
    person("s", "al"),
  ];
  const options = {
    term: "al",
    people: { users, outOfChannel: [person("z", "alex")] },
    channelMentions: false,
    edited: false,
    language: "en" as const,
    viewed: new Map([
      [users[1].id, 42],
      [users[2].id, 93],
    ]),
  };
  const authors = new Map([
    [users[3].id, 0],
    [alice.id, 1],
  ]);
  expect(
    composerMentionChoices({ ...options, authors }).map((r) => r.handle),
  ).toEqual(["al", "leon", "alice", "alvin", "albert", "fred", "alex"]);
  expect(composerMentionChoices(options).map((r) => r.handle)).toEqual([
    "al",
    "alvin",
    "albert",
    "alice",
    "fred",
    "leon",
    "alex",
  ]);
});
