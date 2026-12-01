import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { IntegrationCard } from "../mattermost/integration-cards.ts";
import { PostBodyDisclosure } from "./PostBodyDisclosure.tsx";
import { PublishedPostBody, PublishedPostCards } from "./PublishedPostBody.tsx";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";
import { publishedPostSummary } from "./published-post-summary.ts";
import {
  capturePublishedReadingOrigin,
  publishedOriginLink,
} from "./published-reading-history.ts";

const serverUrl = "https://chat.example.org/";
const url = `${serverUrl}sever/pl/target`;
const watches = new Set<() => void>();
const locale = "en";
const authorName = "Bot";

beforeEach(() => {
  vi.stubGlobal("innerHeight", 1000);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private measure: () => void) {}
      observe() {
        watches.add(this.measure);
      }
      disconnect() {
        watches.delete(this.measure);
      }
    },
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    value: vi.fn(),
    configurable: true,
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("nonempty introduction keeps its authored leading indentation", () => {
  const { container } = render(
    <PublishedPostCards
      cards={[{ pretext: "    Example code", fields: [] }]}
      locale={locale}
      authorName={authorName}
    />,
  );
  expect(
    container.querySelector(".published-card-pretext pre code")?.textContent,
  ).toContain("Example code");
});

test("ordinary messages keep their text nodes without card measurement spans", () => {
  const { container } = render(
    <PublishedPostBody
      message={"An ordinary **bold** paragraph.\n\n- An *emphasized* item"}
      locale={locale}
      authorName={authorName}
    />,
  );
  const paragraph = container.querySelector("p");
  expect(paragraph?.firstChild?.nodeType).toBe(Node.TEXT_NODE);
  expect(paragraph?.querySelector("strong")?.firstChild?.nodeType).toBe(
    Node.TEXT_NODE,
  );
  expect(container.querySelector("li em")?.firstChild?.nodeType).toBe(
    Node.TEXT_NODE,
  );
  expect(container.querySelector("[data-card-text-fragment]")).toBeNull();
});

test.each([false, true])(
  "renders the Markdown introduction of both cards in thread=%s",
  async (inThread) => {
    const open = vi.fn();
    const cards: IntegrationCard[] = [
      {
        pretext: `*Staging* **verified** :+1: [Build log](${url})`,
        title: "Report title",
        authorName: "*CI Bot*",
        fields: [{ title: "**Platform**", value: "*Android*", short: false }],
        text: "**Existing body**",
      },
      { pretext: "**Introduction without a framed card**", fields: [] },
      { pretext: "  \n ", fields: [] },
      { pretext: "\u00a0", fields: [] },
      { pretext: "&nbsp;", fields: [] },
      { authorName: "Second bot", pretext: "&#32;", fields: [] },
    ];
    const { container } = render(
      <PublishedLinkNavigation value={{ serverUrl, open }}>
        <PublishedPostCards
          cards={cards}
          locale={locale}
          authorName={authorName}
          inThread={inThread}
        />
      </PublishedLinkNavigation>,
    );
    const introductions = Array.from(
      container.querySelectorAll<HTMLElement>(".published-card-pretext"),
    );
    expect(introductions).toHaveLength(2);
    expect(introductions[0].querySelector("em")?.textContent).toBe("Staging");
    expect(introductions[0].querySelector("strong")?.textContent).toBe(
      "verified",
    );
    await waitFor(() => expect(introductions[0].textContent).toContain("👍"));
    const link = within(introductions[0]).getByRole("link", {
      name: "Build log",
    });
    await userEvent.click(link);
    expect(open).toHaveBeenCalledExactlyOnceWith(url, link);
    expect(introductions[1].querySelector("strong")?.textContent).toBe(
      "Introduction without a framed card",
    );
    expect(introductions[1].closest("[data-published-card]")).toBeNull();
    expect(screen.getByRole("heading", { name: "Report title" })).toBeTruthy();
    expect(screen.getByText("*CI Bot*")).toBeTruthy();
    expect(screen.getByText("Second bot")).toBeTruthy();
    expect(screen.getByText("**Platform**")).toBeTruthy();
    expect(screen.getByText("Android").tagName).toBe("EM");
    expect(screen.getByText("Existing body").closest("strong")).toBeTruthy();
    expect(publishedPostSummary({ cards })).toBe("Report title");
    expect(publishedPostSummary({ cards: cards.slice(1) })).toBeUndefined();
  },
);

test.each([false, true])(
  "image-only introductions keep the message link in thread=%s",
  (inThread) => {
    const message = `![](${url})`;
    render(
      <PublishedLinkNavigation value={{ serverUrl, open: vi.fn() }}>
        <PublishedPostCards
          cards={[{ pretext: message, fields: [] }]}
          locale={locale}
          authorName={authorName}
          inThread={inThread}
        />
        <PublishedPostBody
          message={message}
          locale={locale}
          authorName={authorName}
          inThread={inThread}
        />
      </PublishedLinkNavigation>,
    );
    expect(
      screen
        .getAllByRole("link", { name: "Image" })
        .map((link) => link.getAttribute("href")),
    ).toEqual([url, url]);
  },
);

test("an introduction can show a Markdown rule and an empty fenced code block", () => {
  const { container } = render(
    <PublishedPostCards
      cards={[
        { pretext: "---", fields: [] },
        { pretext: "`   `", fields: [] },
        { pretext: "```\n```", fields: [] },
      ]}
      locale={locale}
      authorName={authorName}
    />,
  );
  expect(
    container.querySelector(".published-card-pretext p code")?.textContent,
  ).toBe("   ");
  expect(container.querySelector(".published-card-pretext hr")).toBeTruthy();
  expect(
    container.querySelector(".published-card-pretext pre code"),
  ).toBeTruthy();
});

test("renders ordered, structured, linked card text from the cached data", async () => {
  const open = vi.fn();
  const cards: IntegrationCard[] = [
    {
      pretext: "Staging result",
      authorName: "CI Bot",
      authorLink: url,
      title: "Build report",
      titleLink: url,
      text: "**Verified.**",
      color: "#4e927d",
      fields: [
        { title: "Platform", value: "Android", short: true },
        { title: " ", value: " ", short: true },
        { title: "Issues", value: "0", short: true },
        { value: `[Log](${url})\n\n**Ready**`, short: true },
        { title: "Build", short: false },
      ],
      footer: "Nightly report",
    },
    { color: "invalid", fields: [{ title: "Device", short: false }] },
    { fields: [], footer: "Footer only" },
    { fields: [], pretext: "Introduction only" },
    { fields: [], text: " " },
  ];
  render(
    <PublishedLinkNavigation value={{ serverUrl, open }}>
      <PublishedPostCards
        cards={cards}
        locale={locale}
        authorName={authorName}
      />
    </PublishedLinkNavigation>,
  );

  const title = screen.getByRole("heading", { level: 3, name: "Build report" });
  const card = title.closest<HTMLElement>("[data-published-card]");
  if (!card) throw Error("Card is missing");
  expect(card.previousElementSibling?.textContent).toBe("Staging result");
  expect(card.style.borderInlineStartColor).toBe("rgb(78, 146, 125)");
  expect(within(card).getByText("Verified.").closest("strong")).toBeTruthy();
  expect(within(card).getByText("Nightly report")).toBeDefined();
  const fields = Array.from(card.querySelectorAll("dl > div"));
  expect(fields.map((field) => field.querySelector("dt")?.textContent)).toEqual(
    ["Platform", "Issues", "", "Build"],
  );
  expect(fields.map((field) => field.hasAttribute("data-paired"))).toEqual([
    true,
    true,
    false,
    false,
  ]);
  expect(fields[1].querySelector("dd")?.textContent).toBe("0");
  expect(within(card).getByText("Ready").tagName).toBe("STRONG");
  expect(
    within(card).getByRole("link", { name: "Log" }).getAttribute("href"),
  ).toBe(url);
  expect(
    screen.getByText("Device").closest<HTMLElement>("[data-published-card]")
      ?.style.borderInlineStartColor,
  ).toBe("");
  expect(
    screen.getByText("Footer only").closest("[data-published-card]"),
  ).toBeTruthy();
  expect(
    screen.getByText("Introduction only").closest("[data-published-card]"),
  ).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();

  const author = within(card).getByRole("link", { name: "CI Bot" });
  await userEvent.click(author);
  expect(open).toHaveBeenCalledWith(url, author);
});

test("uses the last complete line, exposes buried links, and keeps the post and next card separate", async () => {
  let line = 343;
  let height = 395;
  // jsdom has no layout. Size the card body and its two paragraphs.
  const originalRange = document.createRange.bind(document);
  vi.spyOn(document, "createRange").mockImplementation(() => {
    const range = originalRange();
    range.getClientRects = () =>
      [
        new DOMRect(10, 100 + line - 20, 40, 20),
        new DOMRect(10, 447, 40, 20),
      ] as unknown as DOMRectList;
    return range;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.classList.contains("post-body-disclosure-content"))
        return new DOMRect(10, 100, 300, 750);
      if (this.classList.contains("published-card-body"))
        return new DOMRect(10, 100, 300, height);
      if (this.textContent === "Buried") return new DOMRect(10, 474, 40, 20);
      return new DOMRect(10, 100, 300, 18);
    },
  );
  const cards = [
    { title: "First", text: `A report\n\n[Buried](${url})`, fields: [] },
    { title: "Next", text: "Another report", fields: [] },
  ];
  render(
    <PublishedLinkNavigation value={{ serverUrl, open: vi.fn() }}>
      <PostBodyDisclosure locale={locale}>
        <PublishedPostBody
          message="Main text"
          locale={locale}
          authorName={authorName}
        />
      </PostBodyDisclosure>
      <PublishedPostCards
        cards={cards}
        locale={locale}
        authorName={authorName}
      />
    </PublishedLinkNavigation>,
  );
  const first = screen
    .getByText("First")
    .closest<HTMLElement>("[data-published-card]");
  const next = screen
    .getByText("Next")
    .closest<HTMLElement>("[data-published-card]");
  if (!first || !next) throw Error("Card is missing");
  const action = within(first).getByRole("button", {
    name: "Show full card: First",
  });
  const otherAction = within(next).getByRole("button", {
    name: "Show full card: Next",
  });
  const postAction = screen.getByRole("button", { name: "Show full message" });
  const viewport = first.querySelector<HTMLElement>(".published-card-viewport");
  const link = first.querySelector("a");
  expect(viewport?.style.maxBlockSize).toBe("343px");
  expect(link?.closest("[inert]")).toBeTruthy();
  expect(first.closest(".post-body-disclosure")).toBeNull();

  line = 329;
  act(() => {
    for (const measure of watches) measure();
  });
  expect(viewport?.style.maxBlockSize).toBe("329px");

  const user = userEvent.setup();
  action.focus();
  await user.keyboard("{Enter}");
  expect(action.getAttribute("aria-expanded")).toBe("true");
  expect(action.getAttribute("aria-label")).toBe("Collapse card: First");
  expect(otherAction.getAttribute("aria-expanded")).toBe("false");
  expect(postAction.getAttribute("aria-expanded")).toBe("false");
  expect(link?.closest("[inert]")).toBeNull();
  await user.tab();
  expect(document.activeElement).toBe(link);
  await user.click(action);
  expect(link?.closest("[inert]")).toBeTruthy();

  height = 360;
  act(() => {
    for (const measure of watches) measure();
  });
  expect(within(first).queryByRole("button")).toBeNull();
  expect(document.activeElement).toBe(within(first).getByRole("heading"));

  link?.focus();
  expect(document.activeElement).toBe(link);
  height = 395;
  act(() => {
    for (const measure of watches) measure();
  });
  expect(document.activeElement).toBe(
    within(first).getByRole("button", { name: "Show full card: First" }),
  );
});

test("remeasures the Android card after a height-only resize and keeps whole lines", () => {
  vi.stubGlobal("innerHeight", 400);
  const originalRange = document.createRange.bind(document);
  vi.spyOn(document, "createRange").mockImplementation(() => {
    const range = originalRange();
    range.getClientRects = () =>
      [
        new DOMRect(0, 160, 280, 20),
        new DOMRect(0, 260, 280, 20),
        new DOMRect(0, 326, 280, 20),
      ] as unknown as DOMRectList;
    return range;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains("published-card-body")
        ? new DOMRect(0, 0, 280, 440)
        : new DOMRect(0, 0, 280, 20);
    },
  );
  const { container } = render(
    <PublishedPostCards
      cards={[{ title: "Long report", text: "Report text", fields: [] }]}
      locale={locale}
      authorName={authorName}
    />,
  );
  const android = process.env.TAURI_ENV_PLATFORM === "android";
  const viewport = container.querySelector<HTMLElement>(
    ".published-card-viewport",
  );
  expect(viewport?.style.maxBlockSize).toBe(android ? "180px" : "346px");
  act(() => {
    window.innerHeight = 800;
    window.dispatchEvent(new Event("resize"));
  });
  expect(viewport?.style.maxBlockSize).toBe(android ? "280px" : "346px");
});

test("returns to a repeated link in its card section after an edit and rejects a neighboring match", () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 240, 160),
  );
  const first: IntegrationCard = {
    title: "Initial report",
    text: `[Same](${url}) · [Same](${url})`,
    fields: [],
  };
  const second: IntegrationCard = {
    title: "Different report",
    fields: [],
    text: `[Same](${url}) · [Same](${url})`,
  };
  function fixture(cards: IntegrationCard[], version = 1, prefix = "") {
    return (
      <PublishedLinkNavigation value={{ serverUrl, open: vi.fn() }}>
        <section className="timeline-scroll">
          <article data-post-id="post" data-post-version={version}>
            <PublishedPostBody
              message={`${prefix}[Same](${url})`}
              locale={locale}
              authorName={authorName}
            />
            <PublishedPostCards
              cards={cards}
              locale={locale}
              authorName={authorName}
            />
          </article>
        </section>
      </PublishedLinkNavigation>
    );
  }
  const { container, rerender } = render(fixture([first, second]));
  const row = container.querySelector("article");
  const anchor = row?.querySelectorAll("a")[2];
  if (!row || !anchor) throw Error("Source link is missing");
  const origin = capturePublishedReadingOrigin(anchor, {
    channelId: "room",
    threadRootId: null,
    teamId: "team",
  });
  if (!origin) throw Error("Origin is missing");

  rerender(fixture([first, second], 2, "Edited: "));
  expect(publishedOriginLink(row, origin.link)).toEqual({
    link: row.querySelectorAll("a")[2],
  });

  rerender(fixture([second, first], 3, "Edited: "));
  expect(publishedOriginLink(row, origin.link)).toEqual({
    link: row.querySelectorAll("a")[4],
  });

  const amended = { ...first, text: `Edited: ${first.text}` };
  rerender(fixture([second, amended], 3, "Edited: "));
  expect(publishedOriginLink(row, origin.link)).toEqual({
    notice: "unmatchedLink",
  });

  rerender(fixture([second]));
  expect(publishedOriginLink(row, origin.link)).toEqual({
    notice: "unmatchedLink",
  });

  rerender(fixture([first, first]));
  const indistinguishable = row.querySelectorAll("a")[3];
  const duplicate = capturePublishedReadingOrigin(indistinguishable, {
    channelId: "room",
    threadRootId: null,
    teamId: "team",
  });
  if (!duplicate) throw Error("Duplicate origin is missing");
  rerender(fixture([{ ...first }, { ...first }]));
  expect(publishedOriginLink(row, duplicate.link)).toEqual({
    link: row.querySelectorAll("a")[3],
  });
  rerender(fixture([first], 2));
  expect(publishedOriginLink(row, duplicate.link)).toEqual({
    notice: "unmatchedLink",
  });
  rerender(fixture([first, first], 3));
  expect(publishedOriginLink(row, duplicate.link)).toEqual({
    notice: "unmatchedLink",
  });
});

test.each([false, true])(
  "returns to the original introduction when a duplicate appears after capture in thread=%s",
  (inThread) => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 240, 160),
    );
    const original: IntegrationCard = {
      title: "Build report",
      authorName: "Build agent",
      pretext: `[Report](${url})\n\nDetails`,
      titleLink: url,
      text: "Original result",
      image: { url: "https://example.test/first.png" },
      fields: [],
    };
    const added = {
      ...original,
      text: "Second result",
      image: { url: "https://example.test/second.png" },
    };
    const fixture = (cards: IntegrationCard[], version: number) => (
      <PublishedLinkNavigation value={{ serverUrl, open: vi.fn() }}>
        <section
          className={
            inThread ? "timeline-scroll thread-feed" : "timeline-scroll"
          }
        >
          <article data-post-id="post" data-post-version={version}>
            <PublishedPostCards
              cards={cards}
              locale={locale}
              authorName={authorName}
              inThread={inThread}
            />
          </article>
        </section>
      </PublishedLinkNavigation>
    );
    const { container, rerender } = render(fixture([original], 1));
    const link = screen.getByRole<HTMLAnchorElement>("link", {
      name: "Report",
    });
    const origin = capturePublishedReadingOrigin(link, {
      teamId: "team",
      channelId: "room",
      threadChannelId: "room",
      threadRootId: inThread ? "root" : null,
    });
    const row = container.querySelector("article");
    if (!origin || !row) throw Error("Missing initial reading origin");
    expect(publishedOriginLink(row, origin.link)).toEqual({ link });

    for (const equivalent of [
      { ...original, pretext: original.pretext + "\n" },
      { ...original, pretext: "[Report](/sever/pl/target)\n\nDetails" },
      { ...original, footer: "  " },
      { ...original, text: original.text + "\n" },
      { ...original, titleLink: "/sever/pl/target" },
      { ...original, fields: [{ title: " ", value: " ", short: false }] },
      {
        ...original,
        pretext: `[Report](${url})\n\n[Details](ftp://example.test/)`,
      },
    ]) {
      rerender(fixture([equivalent], 2));
      expect(publishedOriginLink(row, origin.link)).toEqual({ link });
    }
    const table = {
      ...original,
      pretext: `[Report](${url})\n\n|Label|\n|---|\n|Details|`,
      fields: [{ title: "Build", value: "Nightly", short: true }],
    };
    rerender(fixture([table], 3));
    const tableOrigin = capturePublishedReadingOrigin(link, {
      teamId: "team",
      channelId: "room",
      threadChannelId: "room",
      threadRootId: inThread ? "root" : null,
    });
    if (!tableOrigin) throw Error("Missing table origin");
    rerender(
      fixture(
        [
          {
            ...table,
            pretext: table.pretext.replace(
              "|Details|",
              "|[Details](ftp://example.test/)|",
            ),
            fields: [{ ...table.fields[0], title: "  Build  ", short: false }],
          },
        ],
        4,
      ),
    );
    expect(publishedOriginLink(row, tableOrigin.link)).toEqual({ link });
    rerender(
      fixture(
        [{ ...table, fields: [{ ...table.fields[0], title: "Release" }] }],
        5,
      ),
    );
    expect(publishedOriginLink(row, tableOrigin.link)).toEqual({
      notice: "unmatchedLink",
    });
    const footer = { ...original, footer: "Nightly" };
    rerender(fixture([footer], 2));
    const withFooter = capturePublishedReadingOrigin(link, {
      teamId: "team",
      channelId: "room",
      threadChannelId: "room",
      threadRootId: inThread ? "root" : null,
    });
    if (!withFooter) throw Error("Missing footer origin");
    rerender(fixture([{ ...footer, footer: "  Nightly  " }], 3));
    expect(publishedOriginLink(row, withFooter.link)).toEqual({ link });

    rerender(fixture([added, original], 2));
    expect(publishedOriginLink(row, origin.link)).toEqual({
      link: screen.getAllByRole("link", { name: "Report" })[1],
    });
    rerender(fixture([added], 3));
    expect(publishedOriginLink(row, origin.link)).toEqual({
      notice: "unmatchedLink",
    });
    rerender(fixture([original, { ...original }], 3));
    expect(publishedOriginLink(row, origin.link)).toEqual({
      notice: "unmatchedLink",
    });
  },
);

test.each([
  "heading",
  "pretext",
  "image",
  "thumbnail",
  "authorIcon",
  "footerIcon",
] as const)(
  "an introduction link belongs to its card when reports differ by %s",
  (difference) => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 240, 160),
    );
    const pretext = `${difference === "pretext" ? "    Build details\n\n" : ""}[Repeat](${url}) [Repeat](${url})`;
    const first: IntegrationCard = {
      title: "First report",
      ...(difference !== "heading" &&
        difference !== "pretext" && {
          [difference]: { url: "https://example.test/first.png" },
        }),
      pretext,
      text: `[Repeat](${url})`,
      fields: [],
    };
    const second =
      difference === "heading"
        ? { ...first, title: "Second report" }
        : difference === "pretext"
          ? { ...first, pretext: pretext.trimStart() }
          : {
              ...first,
              [difference]: { url: "https://example.test/second.png" },
            };
    function fixture(cards: IntegrationCard[], version: number) {
      return (
        <PublishedLinkNavigation value={{ serverUrl, open: vi.fn() }}>
          <section className="timeline-scroll thread-feed">
            <article data-post-id="reply" data-post-version={version}>
              <PublishedPostBody
                message={first.text ?? ""}
                locale={locale}
                authorName={authorName}
                inThread
              />
              <PublishedPostCards
                cards={cards}
                locale={locale}
                authorName={authorName}
                inThread
              />
            </article>
          </section>
        </PublishedLinkNavigation>
      );
    }
    const { container, rerender } = render(fixture([first, second], 1));
    const row = container.querySelector("article");
    function introduction(cardIndex: number) {
      const pretext = container.querySelector(
        `[data-published-card="${cardIndex}"]`,
      )?.previousElementSibling;
      if (!(pretext instanceof HTMLElement))
        throw Error("Missing introduction of the first report");
      return pretext;
    }
    const introductionLink = (cardIndex: number) =>
      within(introduction(cardIndex)).getAllByRole("link", {
        name: "Repeat",
      })[1];
    if (difference === "pretext") {
      expect(introduction(0).querySelector("pre code")?.textContent).toBe(
        "Build details",
      );
      expect(introduction(1).querySelector("p")?.textContent).toBe(
        "Build details",
      );
    }
    const origin = capturePublishedReadingOrigin(
      introductionLink(0) as HTMLAnchorElement,
      {
        teamId: "team",
        channelId: "other-room",
        threadChannelId: "room",
        threadRootId: "root",
      },
    );
    if (!row || !origin) throw Error("Missing exact thread reading origin");
    rerender(fixture([second, first], 2));
    const landing = publishedOriginLink(row, origin.link);
    expect(landing && "link" in landing ? landing.link : null).toBe(
      introductionLink(1),
    );
    expect(origin).toMatchObject({
      postId: "reply",
      channelId: "room",
      rootId: "root",
      link: { occurrence: 1, card: { part: "pretext", count: 2 } },
    });

    rerender(fixture([second], 3));
    expect(publishedOriginLink(row, origin.link)).toEqual({
      notice: "unmatchedLink",
    });
  },
);
