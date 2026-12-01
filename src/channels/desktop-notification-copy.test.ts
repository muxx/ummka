import { expect, test } from "vitest";
import {
  type IntegrationCard,
  receivedIntegrationCards,
} from "../mattermost/integration-cards.ts";
import { desktopNotificationCopy } from "./desktop-notification-copy.ts";
import { publishedPostSummary } from "./published-post-summary.ts";

type Input = Parameters<typeof desktopNotificationCopy>[0];
const author: NonNullable<Input["author"]> = {
  id: "aaaaaaaaaaaaaaaaaaaaaaaaaa",
  username: "author",
  firstName: "Ada",
  lastName: "Lovelace",
  nickname: "Builder",
  remoteUsername: "",
};
const base: Input = {
  locale: "en",
  channel: { kind: "O", displayName: "News" },
  nameFormat: "username",
  collapsedThreads: false,
  allowUsernameOverride: false,
  author,
  post: { message: "body", rootId: null },
};

test.each<{
  route: string;
  fields: Partial<Input>;
  title: string;
}>([
  { route: "public", fields: {}, title: "News" },
  {
    route: "private with missing local name",
    fields: {
      channel: { kind: "P", displayName: "" },
      event: { channelDisplayName: "Event channel" },
    },
    title: "Event channel",
  },
  {
    route: "direct",
    fields: { channel: { kind: "D", displayName: "john__me" } },
    title: "Direct Message",
  },
  {
    route: "direct without directory",
    fields: {
      channel: undefined,
      event: { channelKind: "D", channelDisplayName: "sender" },
      collapsedThreads: true,
      post: { message: "body", rootId: "root" },
    },
    title: "Reply in Direct Message",
  },
  {
    route: "group",
    fields: { channel: { kind: "G", displayName: "Alice, Bob" } },
    title: "Alice, Bob",
  },
  {
    route: "collapsed reply",
    fields: {
      channel: { kind: "P", displayName: "Review" },
      collapsedThreads: true,
      post: { message: "body", rootId: "root" },
    },
    title: "Reply in Review",
  },
  {
    route: "reply as a flat post",
    fields: { post: { message: "body", rootId: "root" } },
    title: "News",
  },
  {
    route: "new root with collapsed threads enabled",
    fields: { collapsedThreads: true },
    title: "News",
  },
])("formats the $route title", ({ fields, title }) => {
  expect(desktopNotificationCopy({ ...base, ...fields }).title).toBe(title);
});

const table = "One | Two\n--- | ---\nleft | right";
const image = { url: "https://example.test/card.png" };
const threeFields = {
  fallback: "**Summary**",
  pretext: "prefix",
  text: "card",
  image,
};

test.each<{
  caseName: string;
  message: string;
  cards?: Input["post"]["cards"];
  event?: Input["event"];
  body: string;
}>([
  {
    caseName: "Markdown with own link label",
    message: "**bold** and [label](https://example.test/hidden)",
    body: "@author: bold and label",
  },
  {
    caseName: "reference link",
    message: "[named link][ref]\n\n[ref]: https://example.test/hidden",
    body: "@author: named link",
  },
  {
    caseName: "Markdown image alternative",
    message: "![caption](https://example.test/image)",
    body: "@author: caption",
  },
  {
    caseName: "table delimiter ends at the end of the message",
    message: "Status | Owner\n--- | ---",
    body: "@author: Status | Owner --- | ---",
  },
  {
    caseName: "header-only table with a terminated delimiter",
    message: "Status | Owner\n--- | ---\n",
    body: "@author posted a message",
  },
  {
    caseName: "empty leading-pipe header",
    message: "|\n| --- |\n| Blocked |",
    body: "@author: | | --- | | Blocked |",
  },
  {
    caseName: "table with an empty delimiter cell",
    message: "Status | Owner\n--- || ---\nBlocked | Ada",
    body: "@author posted a message",
  },
  {
    caseName: "table-shaped text in a lazy quote continuation",
    message: `> Deployment status:\n${table}`,
    body: "@author: Deployment status: One | Two --- | --- left | right",
  },
  {
    caseName: "table-shaped text in a fully marked quote paragraph",
    message: `> Deployment status:\n${table.replace(/^/gmu, "> ")}`,
    body: "@author: Deployment status: One | Two --- | --- left | right",
  },
  {
    caseName: "table starts after a blank quoted line",
    message: `> Deployment status:\n>\n${table.replace(/^/gmu, "> ")}`,
    body: "@author: Deployment status:",
  },
  {
    caseName: "unindented table ends the previous list",
    message: `- Intro\n${table}`,
    body: "@author: Intro",
  },
  {
    caseName: "a line already indented after the list stays in the item",
    message: `- Intro\n  Detail\n${table}`,
    body: "@author: Intro Detail One | Two --- | --- left | right",
  },
  {
    caseName: "the list hands back a table whose delimiter ends the input",
    message: "- Intro\nStatus | Owner\n--- | ---",
    body: "@author: Intro",
  },
  {
    caseName: "non-prefixed table with a list marker in its first cell",
    message: "- Open | Owner\n--- | ---\nReady | Ada",
    body: "@author posted a message",
  },
  {
    caseName: "non-prefixed table with a quote marker in its first cell",
    message: "> Status | Owner\n--- | ---\nReady | Ada",
    body: "@author posted a message",
  },
  {
    caseName: "list marker starts a table after prose",
    message: "Deployment status:\n- Status | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Deployment status:",
  },
  {
    caseName: "ordered marker starts a table after prose",
    message: "Deployment status:\n2. Status | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Deployment status:",
  },
  {
    caseName: "quote marker starts a table after prose",
    message: "Deployment status:\n> Status | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Deployment status:",
  },
  {
    caseName: "a parenthesized number does not start a table after prose",
    message: "Deployment status:\n2) Status | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Deployment status: 2) Status | Owner --- | --- Blocked | Ada",
  },
  {
    caseName:
      "an unrooted relative reference stays in the paragraph before a table",
    message: "[ref]: runbook\nStatus | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: [ref]: runbook Status | Owner --- | --- Blocked | Ada",
  },
  {
    caseName: "an adjacent rooted definition ends prose before the table",
    message:
      "See [guide][ref]\n[ref]: /docs\nStatus | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: See guide",
  },
  {
    caseName: "a separated rooted definition ends prose before the table",
    message:
      "See [guide][ref]\n\n[ref]: /docs\nStatus | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: See guide",
  },
  {
    caseName: "empty ATX markers leave a table-shaped continuation in prose",
    message: "##\nStatus | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: ## Status | Owner --- | --- Blocked | Ada",
  },
  {
    caseName: "literal HTML in a notification uses the inline link label",
    message: "<div>[runbook](https://example.test/hidden)</div>",
    body: "@author: <div>runbook</div>",
  },
  {
    caseName: "a hash interrupts prose before a table",
    message: "Deployment status:\n#Status | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Deployment status:",
  },
  {
    caseName: "nested quote marker starts a table after quoted prose",
    message:
      "> Deployment status:\n> > Status | Owner\n> --- | ---\n> Blocked | Ada",
    body: "@author: Deployment status:",
  },
  {
    caseName: "one-space continuation belongs to the loose list",
    message: "- Intro\n\n Status | Owner\n --- | ---\n Blocked | Ada",
    body: "@author: Intro Status | Owner --- | --- Blocked | Ada",
  },
  {
    caseName: "leading pipes belong to the indented loose list continuation",
    message:
      "- Intro\n\n | Status | Owner |\n | --- | --- |\n | Blocked | Ada |",
    body: "@author: Intro | Status | Owner | | --- | --- | | Blocked | Ada |",
  },
  {
    caseName: "a dedented bullet can start a table after an indented list",
    message: " - Intro\n+ Status | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Intro",
  },
  {
    caseName: "an indented table starts on its own after two blank lines",
    message: "- Intro\n\n\n Status | Owner\n --- | ---\n Blocked | Ada",
    body: "@author: Intro",
  },
  {
    caseName: "two blank lines separate a table at the previous list indent",
    message: "- Intro\n\n\n  Status | Owner\n  --- | ---\n  Blocked | Ada",
    body: "@author: Intro",
  },
  {
    caseName: "two blank lines separate a table with the same bullet",
    message: "- Intro\n\n\n- Status | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Intro",
  },
  {
    caseName: "one blank line keeps the same bullet in the previous list",
    message: "- Intro\n\n- Status | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Intro Status | Owner --- | --- Blocked | Ada",
  },
  {
    caseName: "an unmarked list bullet keeps its lazy quote context",
    message: "> - Intro\n- Status | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Intro Status | Owner --- | --- Blocked | Ada",
  },
  {
    caseName: "a blank line ends the quote before a standalone table",
    message: "> - Intro\n\n- Status | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Intro",
  },
  {
    caseName: "a definition ends the lazy quote before the next table",
    message:
      "> - Intro\n[ref]: /example\n- Status | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Intro",
  },
  {
    caseName:
      "spaces keep the continuation in a list across blank-looking lines",
    message: "- Intro\n  \n  \n  Status | Owner\n  --- | ---\n  Blocked | Ada",
    body: "@author: Intro Status | Owner --- | --- Blocked | Ada",
  },
  {
    caseName: "a bullet without the separator is prose",
    message: "-\nStatus | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: - Status | Owner --- | --- Blocked | Ada",
  },
  {
    caseName: "the next line belongs to a list item with an empty first line",
    message: "- \nStatus | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Status | Owner --- | --- Blocked | Ada",
  },
  {
    caseName: "space-only line does not end a notification paragraph",
    message: "Deployment status:\n \nStatus | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Deployment status: Status | Owner --- | --- Blocked | Ada",
  },
  {
    caseName: "an empty line starts a table after notification prose",
    message: "Deployment status:\n\nStatus | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Deployment status:",
  },
  {
    caseName:
      "space-only line can continue a list item before an unindented table shape",
    message: "- Intro\n \nStatus | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Intro Status | Owner --- | --- Blocked | Ada",
  },
  {
    caseName: "quoted reference syntax stays literal",
    message: "> [guide][ref]\n>\n> [ref]: /docs",
    body: "@author: [guide][ref] [ref]: /docs",
  },
  {
    caseName: "a reference outside the quote is still resolved",
    message: "> [guide][ref]\n\n[ref]: /docs",
    body: "@author: guide",
  },
  {
    caseName: "a dedented quote can continue an already wrapped list item",
    message: "- Intro\n  Detail\n> Status | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Intro Detail Status | Owner --- | --- Blocked | Ada",
  },
  {
    caseName: "an empty line separates a table from a wrapped list item",
    message: "- Intro\n  Detail\n\n> Status | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Intro Detail",
  },
  {
    caseName: "tab in a table delimiter",
    message: "Status | Owner\n---\t| ---\nReady | Ada",
    body: "@author posted a message",
  },
  {
    caseName: "nonbreaking space in a table delimiter",
    message: "| Status | Owner |\n|\u00a0--- | --- |\n| Ready | Ada |",
    body: "@author posted a message",
  },
  {
    caseName: "newline symbols between table lines",
    message: "Status | Owner\u2424--- | ---\u2424Ready | Ada",
    body: "@author posted a message",
  },
  {
    caseName: "numbered item continues an unordered list",
    message: "- Intro\n1. Status | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Intro Status | Owner --- | --- Blocked | Ada",
  },
  {
    caseName: "a changed unordered bullet continues the previous list",
    message: "- Intro\n+ Status | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Intro Status | Owner --- | --- Blocked | Ada",
  },
  {
    caseName: "one blank line keeps a changed bullet in the list",
    message: "- Intro\n\n+ Status | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Intro Status | Owner --- | --- Blocked | Ada",
  },
  {
    caseName: "two blank lines let a bullet-shaped table start separately",
    message: "- Intro\n\n\n+ Status | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Intro",
  },
  {
    caseName:
      "an indented bullet does not turn a list continuation into a table",
    message: "- Intro\n\n + Status | Owner\n--- | ---\nBlocked | Ada",
    body: "@author: Intro Status | Owner --- | --- Blocked | Ada",
  },
  {
    caseName: "only a table",
    message: table,
    body: "@author posted a message",
  },
  {
    caseName: "leading-pipe delimiter without a matching header",
    message: "One | Two\n| --- | --- |\n| left | right |\nafter",
    body: "@author: One | Two | --- | --- | | left | right | after",
  },
  {
    caseName: "leading-pipe header with an unprefixed delimiter",
    message: "| One | Two |\n--- | ---\nleft | right",
    body: "@author posted a message",
  },
  {
    caseName: "table syntax with no heading pipe",
    message: "Status report\n--- | ---\nleft | right",
    body: "@author: Status report --- | --- left | right",
  },
  {
    caseName: "one leading heading pipe with an unprefixed delimiter",
    message: "| Status report\n--- | ---\nleft | right",
    body: "@author: | Status report --- | --- left | right",
  },
  {
    caseName: "table syntax with no delimiter pipe",
    message: "Status | report\n:---\nleft | right",
    body: "@author: Status | report :--- left | right",
  },
  {
    caseName: "table syntax inside a list item",
    message: `- note\n\n${table.replace(/^/gmu, "  ")}`,
    body: "@author: note One | Two --- | --- left | right",
  },
  {
    caseName: "table syntax quoted inside a list item",
    message: `- note\n\n${table.replace(/^/gmu, "  > ")}`,
    body: "@author: note One | Two --- | --- left | right",
  },
  {
    caseName: "standalone table after a list item",
    message: `- note\n\n${table}`,
    body: "@author: note",
  },
  {
    caseName: "table syntax in an existing paragraph",
    message: `Deployment status:\n${table}`,
    body: "@author: Deployment status: One | Two --- | --- left | right",
  },
  {
    caseName: "separate table after a paragraph",
    message: `Deployment status:\n\n${table}`,
    body: "@author: Deployment status:",
  },
  {
    caseName: "prose immediately after a table",
    message: `${table}\nnext steps`,
    body: "@author: next steps",
  },
  {
    caseName: "prose immediately after a leading-pipe table",
    message: "|One|Two|\n|---|---|\n|left|right|\nnext steps",
    body: "@author: next steps",
  },
  {
    caseName: "table row beginning with a list marker",
    message: `${table}\n- After | Now`,
    body: "@author posted a message",
  },
  {
    caseName: "list that follows a leading-pipe table",
    message: "|One|Two|\n|---|---|\n|left|right|\n- After | Now",
    body: "@author: After | Now",
  },
  {
    caseName: "checked and unchecked tasks",
    message: "- [x] Done\n- [ ] Todo",
    body: "@author: [x] Done [ ] Todo",
  },
  {
    caseName: "reversed task states",
    message: "- [ ] Done\n- [x] Todo",
    body: "@author: [ ] Done [x] Todo",
  },
  {
    caseName: "uppercase task marker in a loose list",
    message: "- [X] Done\n\n- [ ] Todo",
    body: "@author: [X] Done [ ] Todo",
  },
  {
    caseName: "table inside a quoted post",
    message: `Before\n\n${table.replace(/^/gmu, "> ")}\n\nAfter`,
    body: "@author: Before After",
  },
  {
    caseName: "post message precedes the card",
    message: "body",
    cards: [threeFields],
    event: { image: true },
    body: "@author: body",
  },
  {
    caseName: "card fallback precedes pretext and text",
    message: "",
    cards: [threeFields],
    body: "@author: Summary",
  },
  {
    caseName: "first nonempty card supplies its pretext",
    message: "",
    cards: [{}, { pretext: "prefix", text: "text" }, threeFields],
    body: "@author: prefix",
  },
  {
    caseName: "first card with text wins even when Markdown is empty",
    message: "",
    cards: [{ fallback: "---", pretext: "hidden" }, threeFields],
    body: "@author posted an image",
  },
  {
    caseName: "authored spaces do not substitute card text",
    message: "  ",
    cards: [threeFields],
    body: "@author posted an image",
  },
  {
    caseName: "card text precedes card image",
    message: "",
    cards: [{ text: "status", image }],
    body: "@author: status",
  },
  {
    caseName: "uploaded image precedes uploaded file and card image",
    message: "![](https://example.test/hidden)",
    cards: [{ image }],
    event: { image: true, otherFile: true },
    body: "@author uploaded an image",
  },
  {
    caseName: "other file precedes card image",
    message: "",
    cards: [{ image }],
    event: { otherFile: true },
    body: "@author uploaded a file",
  },
  {
    caseName: "only the image of a card",
    message: "",
    cards: [{ image }],
    body: "@author posted an image",
  },
  { caseName: "empty", message: "", body: "@author posted a message" },
])("formats $caseName", ({ message, cards, event, body }) => {
  expect(
    desktopNotificationCopy({
      ...base,
      post: { rootId: null, message, cards },
      event,
    }).body,
  ).toBe(body);
});

test("uses only the permitted integration author and otherwise follows the account's name setting", () => {
  const post = { ...base.post, overrideUsername: "integration" };
  expect(
    desktopNotificationCopy({
      ...base,
      post,
      allowUsernameOverride: true,
      nameFormat: "full_name",
    }).body,
  ).toBe("@integration: body");
  expect(
    desktopNotificationCopy({ ...base, post, nameFormat: "full_name" }).body,
  ).toBe("@Ada Lovelace: body");
  expect(
    desktopNotificationCopy({ ...base, post, nameFormat: "nickname_full_name" })
      .body,
  ).toBe("@Builder: body");
  expect(
    desktopNotificationCopy({
      ...base,
      post,
      author: { ...author, remoteUsername: "remote.author" },
    }).body,
  ).toBe("@remote.author: body");
  expect(
    desktopNotificationCopy({
      ...base,
      post,
      author: undefined,
      event: { senderName: "sender" },
    }).body,
  ).toBe("@sender: body");
  expect(
    desktopNotificationCopy({ ...base, post, author: undefined }).body,
  ).toBe("@Someone: body");
});

test.each([
  { locale: "en" as const, message: "plan", uploaded: "uploaded a file" },
  { locale: "ru" as const, message: "план", uploaded: "загрузил файл" },
])("formats a signed sender name with a single @ in $locale", (sample) => {
  for (const senderName of ["builder", "@builder"]) {
    const input = {
      ...base,
      locale: sample.locale,
      author: undefined,
      post: { rootId: null, message: sample.message },
      event: { senderName, otherFile: true },
    };
    expect(desktopNotificationCopy(input).body).toBe(
      `@builder: ${sample.message}`,
    );
    expect(
      desktopNotificationCopy({
        ...input,
        post: { ...input.post, message: "" },
      }).body,
    ).toBe(`@builder ${sample.uploaded}`);
  }
});

test("formats the prepared card model without changing published excerpts", () => {
  const headingOnly: IntegrationCard = { title: "Build status", fields: [] };
  expect(
    publishedPostSummary({
      message: `- Intro\n\n${table.replace(/^/gmu, "  ")}`,
    }),
  ).toBe("Intro One Two left right");
  expect(publishedPostSummary({ message: table })).toBe("One Two left right");
  expect(publishedPostSummary({ message: `${table}\nnext steps` })).toBe(
    "One Two left right next steps",
  );
  expect(publishedPostSummary({ message: "- [x] Done\n- [ ] Todo" })).toBe(
    "Done Todo",
  );
  expect(publishedPostSummary({ cards: [headingOnly] })).toBe("Build status");
  expect(
    desktopNotificationCopy({
      ...base,
      post: { message: "", rootId: null, cards: [headingOnly] },
    }).body,
  ).toBe("@author posted a message");
  const projected = receivedIntegrationCards(
    {
      props: {
        attachments: [{ fallback: "[Build](https://example.test/hidden)" }],
      },
      metadata: { embeds: [{ type: "message_attachment" }] },
    },
    "complete",
  );
  expect(
    desktopNotificationCopy({
      ...base,
      post: { message: "", rootId: null, cards: projected },
    }).body,
  ).toBe("@author: Build");
});

test("uses Russian titles, text, file and unknown sender strings", () => {
  const russian: Input = {
    ...base,
    locale: "ru",
    channel: { kind: "P", displayName: "Релизы" },
    collapsedThreads: true,
    post: { message: "[план](https://example.test/hidden)", rootId: "root" },
  };
  expect(desktopNotificationCopy(russian)).toEqual({
    title: "Ответ в Релизы",
    body: "@author: план",
  });
  const empty: Input = {
    ...russian,
    channel: { kind: "D", displayName: "личная беседа" },
    post: { message: "", rootId: null },
    author: undefined,
  };
  expect(desktopNotificationCopy(empty)).toEqual({
    title: "Личное сообщение",
    body: "@Кто-то опубликовал сообщение",
  });
  expect(
    desktopNotificationCopy({ ...empty, event: { image: true } }).body,
  ).toBe("@Кто-то загрузил изображение");
  expect(
    desktopNotificationCopy({ ...empty, event: { otherFile: true } }).body,
  ).toBe("@Кто-то загрузил файл");
  expect(
    desktopNotificationCopy({
      ...empty,
      post: { ...empty.post, cards: [{ image }] },
    }).body,
  ).toBe("@Кто-то опубликовал изображение");
});
