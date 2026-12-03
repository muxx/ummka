import { expect, test, vi } from "vitest";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import * as markdown from "../mattermost/post-markdown-lexer.ts";
import {
  publishedMentionTarget,
  requestedMentionNames,
} from "./published-mentions.ts";

function visibleMentionNames(posts: { message: string }[]) {
  const handles = new Set<string>();
  function visit(value: unknown) {
    if (!value || typeof value !== "object") return;
    if (
      "kind" in value &&
      value.kind === "mention" &&
      "handle" in value &&
      typeof value.handle === "string"
    ) {
      if (requestedMentionNames([value.handle]).length)
        handles.add(value.handle);
    } else for (const child of Object.values(value)) visit(child);
  }
  for (const post of posts) visit(publishedPostDocument(post));
  return {
    usernames: requestedMentionNames(handles),
    handles: [...handles].sort(),
  };
}

test("a Unicode continuation cannot shorten the preceding authored username", () => {
  expect(
    visibleMentionNames([
      { message: "@vera-имя @vera.имя @vera_имя @vera\u0301" },
    ]),
  ).toEqual({ usernames: [], handles: [] });
  expect(visibleMentionNames([{ message: "Ask @vera-!" }])).toEqual({
    usernames: ["vera", "vera-"],
    handles: ["vera-"],
  });
});

import { publishedPostDocument } from "./published-post-document.ts";
import { publishedPostExcerpt } from "./published-post-excerpt.ts";

test("batches unique usernames from the same document shown by the renderer", () => {
  const lex = vi.spyOn(markdown, "lexPostMarkdown");
  try {
    const root = {
      message: "**@VERA** `@code`\n\n> - @build. @vera:remote @here",
    };
    const reply = {
      message:
        "| @vera | [@target](https://example.test) |\n| --- | --- |\n| @aria | x |",
    };
    expect(visibleMentionNames([root, reply])).toEqual({
      usernames: ["aria", "build", "build.", "vera"],
      handles: ["aria", "build.", "vera"],
    });
    expect(publishedPostExcerpt(publishedPostDocument(root))).toBe(
      "@VERA @code @build. @vera:remote @here",
    );
    expect(lex).toHaveBeenCalledTimes(2);
  } finally {
    lex.mockRestore();
  }
});

test("matches the full confirmed username first and keeps groups and special mentions distinct", () => {
  const person = channelProfile({ id: "p".repeat(26), username: "vera" });
  const punctuated = channelProfile({ id: "q".repeat(26), username: "vera-" });
  const group = { id: "g".repeat(26), handle: "vera-" };
  const groups = new Map([[group.handle, group]]);
  const people = new Map([
    [person.username, person],
    [punctuated.username, punctuated],
  ]);
  const unmatched = new Set(["vera-."]);
  const target = (handle: string) =>
    publishedMentionTarget(
      { kind: "mention", handle, text: `@${handle}` },
      (name) => people.get(name),
      (name) => groups.get(name),
      (name) => unmatched.has(name),
    );
  expect(target("vera-.")).toEqual({
    kind: "person",
    handle: "vera-",
    profile: punctuated,
  });
  people.delete("vera-");
  unmatched.add("vera-");
  expect(target("vera-.")).toEqual({
    kind: "person",
    handle: "vera",
    profile: person,
  });
  expect(target("vera-else")).toBeUndefined();
  expect(target("vera:remote")).toBeUndefined();
  expect(target("here_")).toBeUndefined();
  unmatched.add("here_");
  expect(target("here_")).toEqual({ kind: "special", handle: "here" });
  people.set("vera", { ...person, deleteAt: 42 });
  expect(target("vera-.")).toBeUndefined();
  people.delete("vera");
  unmatched.add("vera");
  expect(target("vera-.")).toEqual({ kind: "group", handle: "vera-", group });
});

test.each([
  ["here", "-"],
  ["channel", "."],
  ["all", "_"],
])(
  "checks the exact username before trimming to the special mention @%s%s",
  (special, suffix) => {
    const handle = special + suffix;
    const person = channelProfile({ id: "p".repeat(26), username: handle });
    const node = { kind: "mention", handle, text: `@${handle}` } as const;
    expect(
      visibleMentionNames([{ message: `@${handle} @${special}` }]),
    ).toEqual({
      usernames: [handle],
      handles: [handle],
    });
    expect(
      publishedMentionTarget(
        node,
        () => undefined,
        () => undefined,
        () => false,
      ),
    ).toBeUndefined();
    expect(
      publishedMentionTarget(
        node,
        (name) => (name === handle ? person : undefined),
        () => undefined,
        () => false,
      ),
    ).toEqual({ kind: "person", handle, profile: person });
    expect(
      publishedMentionTarget(
        node,
        () => undefined,
        () => undefined,
        (name) => name === handle,
      ),
    ).toEqual({ kind: "special", handle: special });
  },
);

test("Markdown escapes preserve an email and split handle as literals", () => {
  const literal = {
    message: String.raw`mail\_@example.test @vera\.team @maria\:remote`,
  };
  expect(visibleMentionNames([literal])).toEqual({
    usernames: [],
    handles: [],
  });
  expect(publishedPostExcerpt(publishedPostDocument(literal))).toBe(
    "mail_@example.test @vera.team @maria:remote",
  );
  const punctuation = { message: String.raw`(@vera\.) \@escaped @maria!` };
  expect(visibleMentionNames([punctuation])).toEqual({
    usernames: ["maria", "vera"],
    handles: ["maria", "vera"],
  });
});

test("encoded email local-part punctuation never becomes a mention target", () => {
  const post = {
    message: String.raw`mail&#43;@example.test mail\+@example.test !@example.test (@vera). +@maria!`,
  };
  expect(visibleMentionNames([post])).toEqual({
    usernames: ["maria", "vera"],
    handles: ["maria", "vera"],
  });
  expect(publishedPostExcerpt(publishedPostDocument(post))).toBe(
    "mail+@example.test mail+@example.test !@example.test (@vera). +@maria!",
  );
});

test("email ellipses stay literal without changing mention suffixes", () => {
  const post = {
    message: String.raw`Contact mail&#43;@example.test... or mail\+@example.test... Ask @vera...`,
  };
  expect(visibleMentionNames([post])).toEqual({
    usernames: ["vera", "vera.", "vera..", "vera..."],
    handles: ["vera..."],
  });
  expect(publishedPostExcerpt(publishedPostDocument(post))).toBe(
    "Contact mail+@example.test... or mail+@example.test... Ask @vera...",
  );
});

test("quoted email local parts do not look up the address domain as a username", () => {
  const post = {
    message:
      '"first last"@example.test &quot;legal team&quot;@example.net "Ping"@vera',
  };
  expect(visibleMentionNames([post])).toEqual({
    usernames: ["vera"],
    handles: ["vera"],
  });
  expect(publishedPostExcerpt(publishedPostDocument(post))).toBe(
    '"first last"@example.test "legal team"@example.net "Ping"@vera',
  );
});

test.each([
  ['"first @vera"@[192.0.2.1]', '"first @vera"@[192.0.2.1]'],
  ['"first @vera"@[IPv6:2001:db8::1]', '"first @vera"@[IPv6:2001:db8::1]'],
  ['"first @vera"@example&#46;test', '"first @vera"@example.test'],
  [String.raw`"first @vera"@example\.test`, '"first @vera"@example.test'],
  ['"first @vera"@example.test', '"first @vera"@example.test'],
  ['"first :wave: @vera"@example.test', '"first :wave: @vera"@example.test'],
  ['"first a@b.test"@example.test', '"first a@b.test"@example.test'],
  [
    '"first www.example.test"@example.test',
    '"first www.example.test"@example.test',
  ],
  [
    String.raw`"first \"seen\" @vera"@example.test`,
    '"first "seen" @vera"@example.test',
  ],
  ["&quot;first @vera&#34;@example.test", '"first @vera"@example.test'],
])("keeps the complete quoted address %s literal", (address, literal) => {
  const post = { message: `${address} @maria` };
  expect(visibleMentionNames([post])).toEqual({
    usernames: ["maria"],
    handles: ["maria"],
  });
  expect(publishedPostDocument(post)).toEqual([
    {
      kind: "paragraph",
      children: [
        { kind: "text", text: `${literal} ` },
        { kind: "mention", handle: "maria", text: "@maria" },
      ],
    },
  ]);
});

test("ordinary quoted prose continues to expose authored mentions", () => {
  const post = { message: 'Say "ask @vera" or "ask @maria"@invalid' };
  expect(visibleMentionNames([post])).toEqual({
    usernames: ["invalid", "maria", "vera"],
    handles: ["invalid", "maria", "vera"],
  });
});

test("an address outside a quoted local part can still be an automatic link", () => {
  const post = { message: '"first a@b.test"@example.test or a@b.test @maria' };
  const [paragraph] = publishedPostDocument(post);
  expect(paragraph?.kind).toBe("paragraph");
  expect(
    paragraph?.kind === "paragraph" &&
      paragraph.children.filter(({ kind }) => kind === "linkLabel"),
  ).toEqual([
    expect.objectContaining({
      children: [{ kind: "text", text: "a@b.test" }],
    }),
  ]);
  expect(visibleMentionNames([post]).usernames).toEqual(["maria"]);
});

test("keeps emphasis and the visible address when Markdown styles its local part", () => {
  const post = { message: '"first **@vera :wave:**"@example.test @maria' };
  expect(visibleMentionNames([post]).usernames).toEqual(["maria"]);
  expect(publishedPostDocument(post)).toEqual([
    {
      kind: "paragraph",
      children: [
        { kind: "text", text: '"first ' },
        { kind: "strong", children: [{ kind: "text", text: "@vera :wave:" }] },
        { kind: "text", text: '"@example.test ' },
        { kind: "mention", handle: "maria", text: "@maria" },
      ],
    },
  ]);
});

test("an unresolved exact handle blocks already known shorter people and groups", () => {
  const group = { id: "g".repeat(26), handle: "ops" };
  const profile = channelProfile({ id: "v".repeat(26), username: "vera" });
  const people = (name: string) => (name === "vera" ? profile : undefined);
  const groups = (name: string) => (name === "ops" ? group : undefined);
  for (const handle of ["vera-", "ops."]) {
    expect(
      publishedMentionTarget(
        { kind: "mention", handle, text: `@${handle}` },
        people,
        groups,
        () => false,
      ),
    ).toBeUndefined();
  }
});
