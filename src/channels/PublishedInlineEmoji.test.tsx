import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LocalPost } from "../mattermost/local-history.ts";
import { PublishedPostBody, PublishedPostCards } from "./PublishedPostBody.tsx";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";
import { PublishedReaderWindow } from "./PublishedReaderWindow.tsx";
import { SearchPostResult } from "./SearchResultRow.tsx";
import { TimelinePost } from "./TimelinePost.tsx";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const author = () => ({ name: "Vera" });
const time = new Intl.DateTimeFormat("en", { timeZone: "UTC" });
const href = "https://example.test/releases/:tada:/";
const message = [
  ":TADA::wave: :+1: :thumbsup: мир:tada:мир",
  "qa:tada:, :wave:2, _:tada:, :Audit_PENDING: and :MATTERMOST:",
  "Emphasis: :tada:_after_, _before_:tada:, _:tada:_ and :tada:*next*.",
  `[Report :wave:](${href}) · ${href} · <${href}>`,
  "` :tada: ` · ![Plan :tada:](https://example.test/image)",
  "```txt\nstatus=:tada:\n```",
].join("\n\n");

function post(body: string): LocalPost {
  return {
    id: "post",
    channelId: "channel",
    rootId: null,
    userId: "vera",
    createAt: 1,
    updateAt: 1,
    editAt: 0,
    hashtags: "",
    isPinned: false,
    type: "",
    message: body,
    messageSource: body,
  };
}

test("renders named Unicode emoji in a published channel post and thread replies", async () => {
  const row = post(message);
  const { container } = render(
    <PublishedLinkNavigation value={{ serverUrl: href, open: vi.fn() }}>
      <PublishedReaderWindow value={{ limit: 3, open: vi.fn() }}>
        <TimelinePost post={row} locale="en" time={time} author={author} />
        <TimelinePost
          post={{ ...row, id: "reply", rootId: row.id }}
          locale="en"
          time={time}
          author={author}
          inThread
        />
      </PublishedReaderWindow>
    </PublishedLinkNavigation>,
  );
  await waitFor(() => {
    expect(container.querySelector(".published-post p")?.textContent).toBe(
      "🎉👋 👍 👍 мир🎉мир",
    );
  });
  const bodies = [...container.querySelectorAll(".published-post")];
  expect(bodies).toHaveLength(2);
  for (const body of bodies) {
    const [intro, scope, emphasis] = body.querySelectorAll("p");
    expect(intro.textContent).toBe("🎉👋 👍 👍 мир🎉мир");
    expect(scope.textContent).toBe(
      "qa:tada:, :wave:2, _:tada:, :Audit_PENDING: and :MATTERMOST:",
    );
    expect(emphasis.innerHTML).toBe(
      "Emphasis: 🎉<em>after</em>, <em>before</em>🎉, <em>🎉</em> and 🎉<em>next</em>.",
    );
    expect(
      [...body.querySelectorAll("a")].map((a) => [
        a.textContent,
        a.getAttribute("href"),
      ]),
    ).toEqual([
      ["Report 👋", href],
      [href, href],
      [href, href],
      ["Plan :tada:", "https://example.test/image"],
    ]);
    expect(body.querySelector("p code")?.textContent).toBe(":tada:");
    expect(
      body.querySelector("pre code, .post-code-preview code")?.textContent,
    ).toBe("status=:tada:");
  }
  expect(row.messageSource).toBe(message);
});

test("uses the same inline emoji in channel details and integration card text", async () => {
  const { container } = render(
    <>
      <PublishedPostBody message="About :tada:" locale="en" authorName="Vera" />
      <PublishedPostCards
        cards={[{ text: "Result :tada:", fields: [] }]}
        locale="en"
        authorName="Vera"
      />
    </>,
  );
  await waitFor(() => {
    expect(
      [...container.querySelectorAll(".published-post p")].map(
        (p) => p.textContent,
      ),
    ).toEqual(["About 🎉", "Result 🎉"]);
  });
});

test("matches authored names and boundaries before decoding entities once", async () => {
  const cases = [
    ["&#58;tada&#58; and :ta&#100;a:", ":tada: and :tada:"],
    ["&colon;tada&colon;", ":tada:"],
    ["&#97;:tada: and :tada:&#97;", "a🎉 and 🎉a"],
    ["&#58;TADA: :ta&#100;a: :tada:", ":TADA: :tada: 🎉"],
    [
      "&amp;#58;tada&amp;#58; :Audit_PENDING: :tada:",
      "&#58;tada&#58; :Audit_PENDING: 🎉",
    ],
    ["&amp;#58; :Audit_PENDING: &amp;#58;", "&#58; :Audit_PENDING: &#58;"],
    ["&amp;#58; plain &amp;#58;", "&#58; plain &#58;"],
    [
      String.raw`\:tada: \\:tada: \\\:tada: :tada\:`,
      String.raw`:tada: \🎉 \:tada: :tada:`,
    ],
    ["A &#10;:tada: B", "A 🎉 B"],
  ];
  const row = post(cases.map(([source]) => source).join("\n\n"));
  const { container } = render(
    <>
      <TimelinePost post={row} locale="en" time={time} author={author} />
      <TimelinePost
        post={{ ...row, id: "reply", rootId: row.id }}
        locale="en"
        time={time}
        author={author}
        inThread
      />
    </>,
  );
  const bodies = container.querySelectorAll(".published-post");
  expect(bodies).toHaveLength(2);
  for (const body of bodies) {
    const paragraphs = [...body.querySelectorAll("p")];
    await waitFor(() => {
      expect(paragraphs.at(-1)?.innerHTML).toBe("A <br>🎉 B");
    });
    expect(paragraphs.map((paragraph) => paragraph.textContent)).toEqual(
      cases.map(([, expected]) => expected),
    );
  }
});

test("keeps a matched emoji, rich styling and passive link labels in a message search row", async () => {
  const { container } = render(
    <SearchPostResult
      row={{
        id: "post",
        message: "**Status** [Guide :wave:](https://example.test/) · `:wave:`",
        cards: [],
      }}
      pattern={() => /wave/giu}
      language="en"
      online
      restored={false}
      open={vi.fn()}
    />,
  );
  const button = container.querySelector("button");
  if (!button) throw Error("Missing search result button");
  const row = button.closest("li");
  if (!row) throw Error("Missing message result row");
  expect(button.getAttribute("aria-label")).toBe(
    "Status Guide :wave: · :wave:",
  );
  expect(row.querySelector("a")).toBeNull();
  expect(row.querySelector(".search-result-excerpt strong")?.textContent).toBe(
    "Status",
  );
  await waitFor(() => {
    expect(
      [...row.querySelectorAll("mark")].map((node) => node.textContent),
    ).toEqual(["👋", "wave"]);
  });
  expect(row.querySelector("code mark, mark code")?.textContent).toBe("wave");
});
