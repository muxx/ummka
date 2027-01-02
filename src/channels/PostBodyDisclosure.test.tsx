import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createPortal } from "react-dom";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { isMobile, targetPlatform } from "../build-platform.ts";
import type { TimelineMessage } from "./conversation-rows.ts";
import { DisclosureMention } from "./disclosure-mentions.tsx";
import { IntegrationCardDisclosure } from "./IntegrationCardDisclosure.tsx";
import { PostBodyDisclosure } from "./PostBodyDisclosure.tsx";
import * as markdown from "./published-post-document.ts";
import { TimelinePost } from "./TimelinePost.tsx";

const viewportClass = "post-body-disclosure-viewport";
const contentClass = "post-body-disclosure-content";
const watches = new Map<Element, ResizeObserverCallback>();

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(element: Element) {
        watches.set(element, this.callback);
      }
      disconnect() {
        for (const [element, callback] of watches)
          if (callback === this.callback) watches.delete(element);
      }
    },
  );
  vi.stubGlobal("innerHeight", 1331);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function resized() {
  act(() => {
    for (const callback of watches.values()) (callback as () => void)();
  });
}

test("uses the rendered threshold with a strict boundary and remeasures width and content", () => {
  let rendered = 720;
  let width = 640;
  const internalChanges = vi.spyOn(MutationObserver.prototype, "observe");
  const subscriptions = () =>
    internalChanges.mock.calls.filter(
      ([node]) =>
        node instanceof HTMLElement && node.classList.contains(contentClass),
    );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains(contentClass)
        ? new DOMRect(0, 0, width, rendered)
        : new DOMRect();
    },
  );
  const body = render(
    <PostBodyDisclosure locale="en">A tall fixture</PostBodyDisclosure>,
  );
  expect(screen.queryByRole("button")).toBeNull();
  expect(subscriptions()).toHaveLength(0);
  rendered = 721;
  resized();
  const action = screen.getByRole("button", { name: "Show full message" });
  const panel = body.container.querySelector<HTMLElement>(`.${viewportClass}`);
  expect(panel?.id).toBe(action.getAttribute("aria-controls"));
  expect(panel?.style.maxBlockSize).toBe("720px");
  expect(action.getAttribute("aria-expanded")).toBe("false");
  expect(subscriptions()).toHaveLength(1);
  width = 0;
  rendered = 0;
  resized();
  expect(action.isConnected).toBe(true);
  width = 800;
  rendered = 240;
  resized();
  expect(screen.queryByRole("button")).toBeNull();
  expect(panel?.hasAttribute("data-folded")).toBe(false);
});

test.each([
  { settled: 680, transient: 800, folded: false },
  { settled: 800, transient: 680, folded: true },
])(
  "uses the last size reported before a React layout commit ($settled px)",
  ({ settled, transient, folded }) => {
    let height = settled;
    let readingTop = 16;
    vi.stubGlobal("CSS", { escape: (id: string) => id });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (
          this.classList.contains(contentClass) ||
          this.dataset.postId === "previous"
        )
          return new DOMRect(0, -900, 640, height);
        if (this.classList.contains("timeline-scroll"))
          return new DOMRect(0, 0, 640, 500);
        return new DOMRect(0, readingTop, 640, 100);
      },
    );
    const { container } = render(
      <div className="timeline-scroll">
        <article data-post-id="previous">
          <PostBodyDisclosure locale="en">
            A reflowing message
          </PostBodyDisclosure>
        </article>
        <article data-post-id="visible">The visible reading line</article>
      </div>,
    );
    const pane = container.querySelector<HTMLElement>(".timeline-scroll");
    if (!pane) throw Error("Missing timeline");
    pane.scrollTop = 1000;
    act(() => {
      height = transient;
      resized();
      // The parent timeline laid out a new viewport before the second observation.
      readingTop = 40;
      height = settled;
      resized();
    });
    const panel = container.querySelector(`.${viewportClass}`);
    expect(panel?.hasAttribute("data-folded")).toBe(folded);
    expect(pane.scrollTop).toBe(1000);
    expect(
      Boolean(screen.queryByRole("button", { name: "Show full message" })),
    ).toBe(folded);
  },
);

test("uses mobile window height after rotation and keeps the desktop threshold", () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains(contentClass)
        ? new DOMRect(0, 0, 440, 400)
        : new DOMRect();
    },
  );
  const { container } = render(
    <PostBodyDisclosure locale="ru">Ширина не задаёт порог</PostBodyDisclosure>,
  );
  expect(screen.queryByRole("button")).toBeNull();
  act(() => {
    window.innerHeight = 641;
    window.dispatchEvent(new Event("resize"));
  });
  const action = screen.queryByRole("button", { name: "Показать полностью" });
  expect(Boolean(action)).toBe(isMobile);
  const panel = container.querySelector<HTMLElement>(`.${viewportClass}`);
  expect(panel?.style.maxBlockSize).toBe(isMobile ? "375px" : "720px");
});

test.runIf(targetPlatform === "ios")(
  "iOS keeps a message open when the keyboard shrinks innerHeight",
  () => {
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
      852,
    );
    vi.stubGlobal("innerHeight", 852);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        return this.classList.contains(contentClass)
          ? new DOMRect(0, 0, 440, 400)
          : new DOMRect();
      },
    );
    const { container } = render(
      <>
        <PostBodyDisclosure locale="ru">Сообщение</PostBodyDisclosure>
        <div className="draft-box">
          <textarea />
        </div>
      </>,
    );
    screen.getByRole("textbox").focus();
    act(() => {
      window.innerHeight = 641;
      window.dispatchEvent(new Event("resize"));
    });
    expect(screen.queryByRole("button")).toBeNull();
    expect(
      container.querySelector<HTMLElement>(`.${viewportClass}`)?.style
        .maxBlockSize,
    ).toBe("480px");
  },
);

test("expands by keyboard and preserves the text or the closing button at its reading position", async () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const paneOffset = this.closest(".timeline-scroll")?.scrollTop ?? 0;
      if (this.classList.contains(contentClass))
        return new DOMRect(0, 0, 500, 1000);
      if (this.classList.contains(viewportClass)) {
        const folded = this.hasAttribute("data-folded");
        return new DOMRect(
          0,
          (folded ? 100 : 120) - paneOffset,
          500,
          folded ? 720 : 1000,
        );
      }
      if (this.classList.contains("post-body-disclosure-action"))
        return new DOMRect(
          0,
          (this.getAttribute("aria-expanded") === "true" ? 1120 : 820) -
            paneOffset,
          150,
          24,
        );
      return new DOMRect();
    },
  );
  const { container } = render(
    <div className="timeline-scroll">
      <PostBodyDisclosure locale="en">A thousand pixels</PostBodyDisclosure>
    </div>,
  );
  const pane = container.querySelector<HTMLElement>(".timeline-scroll");
  if (!pane) throw Error("Missing timeline");
  pane.scrollTop = 250;
  const action = screen.getByRole("button", { name: "Show full message" });
  action.focus();
  const keys = userEvent.setup();
  await keys.keyboard("{Enter}");
  expect(screen.getByRole("button", { name: "Collapse message" })).toBe(action);
  expect(action.getAttribute("aria-expanded")).toBe("true");
  expect(pane.scrollTop).toBe(270);
  expect(document.activeElement).toBe(action);
  pane.scrollTop = 840;
  await keys.keyboard(" ");
  expect(action.getAttribute("aria-expanded")).toBe("false");
  expect(pane.scrollTop).toBe(540);
  expect(document.activeElement).toBe(action);
});

test("removes fully clipped controls from sequential focus and remeasures them without altering authored states", async () => {
  let below = 780;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.classList.contains(contentClass))
        return new DOMRect(0, 0, 500, 1000);
      if (this.classList.contains(viewportClass))
        return new DOMRect(0, 0, 500, 720);
      return new DOMRect(
        0,
        this.hasAttribute("data-below") ? below : 120,
        100,
        24,
      );
    },
  );
  const ui = (managed = false) => (
    <PostBodyDisclosure locale="en">
      <button type="button">Visible action</button>
      <button type="button" data-below>
        Clipped action
      </button>
      <button type="button" data-below inert>
        Authored inert action
      </button>
      <button type="button" data-below inert={managed}>
        Managed action
      </button>
      <button type="button" data-below disabled>
        Disabled action
      </button>
      <dialog open>
        <button type="button" data-below>
          Top layer action
        </button>
      </dialog>
      {createPortal(
        <button type="button" data-below>
          Portal action
        </button>,
        document.body,
      )}
    </PostBodyDisclosure>
  );
  const { rerender } = render(ui());
  const disclosure = screen.getByRole("button", { name: "Show full message" });
  disclosure.scrollIntoView = vi.fn();
  const clipped = screen.getByText("Clipped action");
  const disabled = screen.getByText("Disabled action");
  const authored = screen.getByText("Authored inert action");
  const managed = screen.getByText("Managed action");
  const visible = screen.getByText("Visible action");
  expect(clipped.hasAttribute("inert")).toBe(true);
  expect(managed.hasAttribute("inert")).toBe(true);
  expect(visible.hasAttribute("inert")).toBe(false);
  expect(screen.getByText("Top layer action").hasAttribute("inert")).toBe(
    false,
  );
  expect(screen.getByText("Portal action").hasAttribute("inert")).toBe(false);
  rerender(ui(true));
  below = 670;
  resized();
  expect(clipped.hasAttribute("inert")).toBe(false);
  expect(authored.hasAttribute("inert")).toBe(true);
  expect(managed.hasAttribute("inert")).toBe(true);
  expect(disabled.hasAttribute("disabled")).toBe(true);
  expect(disabled.hasAttribute("inert")).toBe(false);

  clipped.focus();
  below = 780;
  resized();
  expect(clipped.hasAttribute("inert")).toBe(true);
  expect(document.activeElement).toBe(disclosure);
  expect(disclosure.scrollIntoView).toHaveBeenCalledOnce();
  await userEvent.keyboard("{Enter}");
  expect(clipped.hasAttribute("inert")).toBe(false);
  expect(authored.hasAttribute("inert")).toBe(true);
  expect(managed.hasAttribute("inert")).toBe(true);
  expect(disabled.hasAttribute("disabled")).toBe(true);
  await userEvent.tab();
  expect(document.activeElement).toBe(clipped);
});

test("keeps the following reading position when a post above the viewport gains a disclosure", () => {
  let sourceHeight = 720;
  vi.stubGlobal("CSS", { escape: (id: string) => id });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const pane = this.closest(".timeline-scroll");
      const preceding = pane?.querySelector('[data-post-id="previous"]');
      const disclosure = preceding?.querySelector("button");
      const top = pane?.scrollTop ?? 0;
      if (this === pane) return new DOMRect(0, 0, 500, 500);
      if (this.classList.contains(contentClass))
        return new DOMRect(0, -top, 500, sourceHeight);
      const precedingHeight = 720 + (disclosure ? 24 : 0);
      if (this === preceding) return new DOMRect(0, -top, 500, precedingHeight);
      return new DOMRect(0, precedingHeight + 70 - top, 500, 40);
    },
  );
  const { container } = render(
    <div className="timeline-scroll">
      <article data-post-id="previous">
        <PostBodyDisclosure locale="en">Earlier content</PostBodyDisclosure>
      </article>
      <article data-post-id="visible">Current reading position</article>
    </div>,
  );
  const pane = container.querySelector<HTMLElement>(".timeline-scroll");
  if (!pane) throw Error("Missing timeline");
  pane.scrollTop = 770;
  sourceHeight = 721;
  resized();
  expect(
    screen.getByRole("button", { name: "Show full message" }),
  ).toBeTruthy();
  expect(pane.scrollTop).toBe(794);
  expect(
    screen.getByText("Current reading position").getBoundingClientRect().top,
  ).toBe(20);
});

test("retains a channel row’s choice after edits and keeps the same post in an open thread independent", async () => {
  let height = 900;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains(contentClass)
        ? new DOMRect(0, 0, 480, height)
        : new DOMRect();
    },
  );
  const parse = vi.spyOn(markdown, "publishedPostDocument");
  const time = new Intl.DateTimeFormat("en", { timeZone: "UTC" });
  const post: TimelineMessage = {
    id: "example-id",
    channelId: "example-channel",
    userId: "user",
    rootId: null,
    message: "Original long body",
    messageSource: null,
    createAt: 1,
    updateAt: 1,
    editAt: 0,
    hashtags: "",
    isPinned: false,
    type: "",
  };
  function lanes(message: string, neighbor: string) {
    const row = { ...post, message, editAt: message === post.message ? 0 : 2 };
    const author = () => ({ name: "Synthetic author" });
    return (
      <>
        <section aria-label="Channel">
          <TimelinePost post={row} author={author} time={time} locale="en" />
          <TimelinePost
            post={{ ...post, id: "neighbor", message: neighbor }}
            author={author}
            time={time}
            locale="en"
          />
        </section>
        <section aria-label="Thread">
          <TimelinePost post={row} author={author} time={time} locale="en" />
        </section>
      </>
    );
  }
  const { rerender } = render(lanes(post.message, "Neighbor"));
  const [channel, neighbor] = within(
    screen.getByRole("region", { name: "Channel" }),
  ).getAllByRole("article");
  const thread = within(screen.getByRole("region", { name: "Thread" }));
  const channelAction = within(channel).getByRole("button", {
    name: "Show full message",
  });
  const threadAction = thread.getByRole("button", {
    name: "Show full message",
  });
  expect(channelAction.getAttribute("aria-controls")).not.toBe(
    threadAction.getAttribute("aria-controls"),
  );
  expect(parse).toHaveBeenCalledTimes(3);
  await userEvent.click(channelAction);
  expect(parse).toHaveBeenCalledTimes(3);
  rerender(lanes(post.message, "Updated neighbor"));
  expect(parse).toHaveBeenCalledTimes(4);
  expect(channelAction.getAttribute("aria-expanded")).toBe("true");
  expect(threadAction.getAttribute("aria-expanded")).toBe("false");
  expect(
    within(neighbor).getByRole("button").getAttribute("aria-expanded"),
  ).toBe("false");
  rerender(lanes("Edited long body", "Updated neighbor"));
  expect(channelAction.getAttribute("aria-expanded")).toBe("true");
  expect(threadAction.getAttribute("aria-expanded")).toBe("false");
  height = 100;
  resized();
  expect(channelAction.isConnected).toBe(false);
  expect(threadAction.isConnected).toBe(false);
});

test("a folded message mounts only readable mentions and restores its tail on expansion", async () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.classList.contains(contentClass))
        return new DOMRect(0, 0, 600, 1500);
      return new DOMRect(
        0,
        this.closest("[data-disclosure-mention=tail]") ? 1400 : 20,
        100,
        18,
      );
    },
  );
  render(
    <PostBodyDisclosure locale="en">
      <DisclosureMention handle="first" literal="@first">
        First profile
      </DisclosureMention>
      <DisclosureMention handle="tail" literal="@tail">
        Tail profile
      </DisclosureMention>
    </PostBodyDisclosure>,
  );
  expect(screen.getByText("First profile")).toBeTruthy();
  expect(screen.getByText("@tail")).toBeTruthy();
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Show full message" }));
  expect(screen.getByText("Tail profile")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Collapse message" }));
  expect(screen.getByText("@tail")).toBeTruthy();
});

test.each(["post", "attachment"])(
  "a nested content change moves a mention across a fixed %s cutoff",
  async (surface) => {
    const cutoff = surface === "post" ? 720 : 360;
    const range = document.createRange.bind(document);
    vi.spyOn(document, "createRange").mockImplementation(() => {
      const r = range();
      r.getClientRects = () =>
        [new DOMRect(0, cutoff - 20, 50, 20)] as unknown as DOMRectList;
      return r;
    });
    const remove = vi.fn();
    const register = vi.fn(() => remove);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (
          this.classList.contains(contentClass) ||
          this.classList.contains("published-card-body")
        )
          return new DOMRect(0, 0, 390, 1018);
        if (this.classList.contains(viewportClass))
          return new DOMRect(0, 0, 390, 720);
        const resolved = document.querySelector("[data-emoji-cell] img");
        return new DOMRect(15, resolved ? cutoff - 20 : cutoff + 20, 0, 0);
      },
    );
    const table = (
      <table>
        <tbody>
          <tr>
            <td data-emoji-cell="">:custom:</td>
          </tr>
          <tr>
            <td>
              <DisclosureMention
                handle="sample"
                literal="@sample"
                register={register}
              >
                Sample
              </DisclosureMention>
            </td>
          </tr>
        </tbody>
      </table>
    );
    const result = render(
      surface === "post" ? (
        <PostBodyDisclosure locale="en">{table}</PostBodyDisclosure>
      ) : (
        <IntegrationCardDisclosure locale="en" label="Synthetic attachment">
          {table}
        </IntegrationCardDisclosure>
      ),
    );
    const cell = result.getByText(":custom:");
    expect(register).not.toHaveBeenCalled();
    await act(async () => cell.replaceChildren(document.createElement("img")));
    expect(register).toHaveBeenCalledWith("sample", undefined);
    await act(async () => cell.replaceChildren(":custom:"));
    expect(remove).toHaveBeenCalledOnce();
  },
);

test("resolving a handle across the fold keeps its registration stable", () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.classList.contains(contentClass))
        return new DOMRect(0, 0, 340, 900);
      if (this.classList.contains(viewportClass))
        return new DOMRect(0, 0, 340, 720);
      const top =
        this.hasAttribute("data-mention-origin") || this.textContent === "@jo"
          ? 705
          : 727;
      return new DOMRect(0, top, 100, 18);
    },
  );
  const register = vi.fn();
  const view = render(
    <PostBodyDisclosure locale="en">
      <DisclosureMention handle="jo" literal="@jo">
        <span ref={register}>Joseph Longname</span>
      </DisclosureMention>
    </PostBodyDisclosure>,
  );
  for (let frame = 0; frame < 7; frame++) {
    resized();
    expect(view.container.querySelector("[data-mention-clipped]")).toBeNull();
    expect(screen.getByText("Joseph Longname")).toBeTruthy();
  }
  expect(register).toHaveBeenCalledOnce();
});

test.each([718, 722])(
  "a resize transfers focus when the mention marker is clipped and its button starts at %i px",
  (buttonTop) => {
    let height = 500;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this.classList.contains(contentClass))
          return new DOMRect(0, 0, 500, height);
        if (this.classList.contains(viewportClass))
          return new DOMRect(0, 0, 500, Math.min(720, height));
        return new DOMRect(
          0,
          height <= 720
            ? 100
            : this.hasAttribute("data-mention-origin")
              ? 720
              : buttonTop,
          110,
          18,
        );
      },
    );
    const scroll = vi.fn();
    const previous = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scroll;
    onTestFinished(() => {
      HTMLElement.prototype.scrollIntoView = previous;
    });
    render(
      <PostBodyDisclosure locale="en">
        <DisclosureMention handle="tail" literal="@tail">
          <button type="button">Tail profile</button>
        </DisclosureMention>
      </PostBodyDisclosure>,
    );
    screen.getByRole("button", { name: "Tail profile" }).focus();
    height = 800;
    resized();
    expect(screen.getByText("@tail")).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Show full message" }),
    );
    expect(scroll).toHaveBeenCalledOnce();
  },
);
