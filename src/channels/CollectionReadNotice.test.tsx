import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { ChannelListRetry } from "./ChannelListState.tsx";
import { CollectionHeader } from "./CollectionHeader.tsx";
import {
  type CollectionKind,
  CollectionReadNotice,
} from "./CollectionReadNotice.tsx";
import { CollectionScroll } from "./CollectionScroll.tsx";
import { ContextPanelHeader } from "./ContextPanelHeader.tsx";
import { ListRefresh } from "./ListLoading.tsx";
import { PaneVisible } from "./pane-visible.ts";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function Collection({
  status,
  refresh,
  kind = "all",
}: {
  kind?: CollectionKind;
  status: string;
  refresh: () => void;
}) {
  const list = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <>
      <header>
        <h2 ref={heading}>Saved messages</h2>
        <ListRefresh active={status === "refreshing"} language="en" />
      </header>
      <CollectionScroll pane={list} label="Messages">
        <CollectionReadNotice
          kind={kind}
          status={status}
          hasResponse
          online
          language="en"
          list={list}
          heading={heading}
          refresh={refresh}
        />
        <button type="button" data-collection-post="saved">
          Preserved message
        </button>
      </CollectionScroll>
    </>
  );
}

test.each(["all", "pins", "mentions", "reactions"] as const)(
  "keeps %s rows and retry focus while delaying refresh for five seconds",
  (kind) => {
    vi.useFakeTimers();
    mockHeaderResize();
    const refresh = vi.fn();
    const view = render(
      <Collection kind={kind} status="network" refresh={refresh} />,
    );
    const row = screen.getByRole("button", { name: "Preserved message" });
    const retry = screen.getByRole("button", { name: /Retry update:/ });
    retry.focus();
    fireEvent.click(retry);
    expect(refresh).toHaveBeenCalledOnce();
    const region = screen.getByRole("region", { name: "Messages" });
    view.rerender(
      <Collection kind={kind} status="refreshing" refresh={refresh} />,
    );
    expect(document.activeElement).toBe(region);
    act(() => vi.advanceTimersByTime(4_999));
    expect(screen.queryByText("Updating the list…")).toBeNull();
    expect(screen.getByRole("button", { name: "Preserved message" })).toBe(row);
    act(() => vi.advanceTimersByTime(1));
    expect(
      screen.getByText("Updating the list…").closest("header"),
    ).toBeTruthy();
    expect(document.activeElement).toBe(region);
    view.rerender(<Collection kind={kind} status="ready" refresh={refresh} />);
    expect(screen.queryByText("Updating the list…")).toBeNull();
    expect(document.activeElement).toBe(row);
  },
);

test.each([true, false])(
  "restores Retry on repeat failure only if focus stayed on the list (%s)",
  (stayed) => {
    const panel = (status: string) => (
      <Collection status={status} refresh={vi.fn()} />
    );
    const view = render(panel("network"));
    fireEvent.click(screen.getByRole("button", { name: /Retry update:/ }));
    view.rerender(panel("refreshing"));
    const row = screen.getByRole("button", { name: "Preserved message" });
    if (!stayed) row.focus();
    view.rerender(panel("network"));
    expect(document.activeElement).toBe(
      stayed ? screen.getByRole("button", { name: /Retry update:/ }) : row,
    );
  },
);

test("keeps a labelled dot on WebViews without ResizeObserver", () => {
  vi.useFakeTimers();
  vi.stubGlobal("ResizeObserver", undefined);
  const view = render(<Collection status="refreshing" refresh={vi.fn()} />);
  const header = screen.getByRole("banner");
  Object.defineProperty(header, "offsetWidth", { value: 480 });
  act(() => vi.advanceTimersByTime(5_000));
  expect(
    header.querySelector(".list-refresh[data-visible][data-narrow]"),
  ).toBeTruthy();
  expect(screen.getByText("Updating the list…").getAttribute("role")).toBe(
    "status",
  );
  view.unmount();
});

test("fades from full opacity when motion is enabled after entry was skipped", () => {
  vi.useFakeTimers();
  const preference = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => preference);
  const view = render(<Collection status="refreshing" refresh={vi.fn()} />);
  const indicator = view.container.querySelector(".list-refresh");
  const animate = vi.fn(() => ({ cancel: vi.fn(), onfinish: () => {} }));
  Object.defineProperty(indicator, "animate", { value: animate });
  act(() => vi.advanceTimersByTime(5_000));
  expect(animate).not.toHaveBeenCalled();
  preference.matches = true;
  preference.dispatchEvent(new Event("change"));
  view.rerender(<Collection status="ready" refresh={vi.fn()} />);
  expect(animate).toHaveBeenCalledWith(
    { opacity: [1, 0] },
    expect.objectContaining({ duration: 160 }),
  );
  act(() => animate.mock.results[0].value.onfinish());
  expect(indicator?.hasAttribute("data-fading")).toBe(false);
});

test("cancels the pending announcement when a quick refresh completes", () => {
  vi.useFakeTimers();
  const refresh = vi.fn();
  const view = render(<Collection status="refreshing" refresh={refresh} />);
  const row = screen.getByRole("button", { name: "Preserved message" });
  row.focus();
  expect(screen.queryByText("Updating the list…")).toBeNull();
  act(() => vi.advanceTimersByTime(2_500));
  view.rerender(<Collection status="ready" refresh={refresh} />);
  act(() => vi.advanceTimersByTime(3_000));
  expect(screen.queryByText("Updating the list…")).toBeNull();
  expect(document.activeElement).toBe(row);
});

test.each([
  ["all", "Loading saved messages…"],
  ["pins", "Loading messages…"],
  ["mentions", "Loading mentions…"],
  ["reactions", "Loading reactions…"],
] as const)(
  "delays %s on first read and resets when reopened",
  (kind, label) => {
    vi.useFakeTimers();
    const open = () =>
      render(<Collection kind={kind} status="loading" refresh={vi.fn()} />);
    const first = open();
    act(() => vi.advanceTimersByTime(900));
    first.unmount();
    const second = open();
    const status = second.container.querySelector(
      '.panel-state--pending [role="status"]',
    );
    expect(status?.textContent).toBe("");
    act(() => vi.advanceTimersByTime(999));
    expect(screen.queryByText(label)).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText(label)).toBe(status);
    second.rerender(
      <Collection kind={kind} status="ready" refresh={vi.fn()} />,
    );
    expect(screen.queryByText(label)).toBeNull();
  },
);

function mockHeaderResize() {
  let resize = () => {};
  const observed = new Set<Element>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe(element: Element) {
        observed.add(element);
      }
      disconnect() {
        observed.clear();
      }
    },
  );
  return (element: Element | null) => {
    if (element && observed.has(element)) resize();
  };
}

test("refresh adapts to width and title clipping without restarting the timer", () => {
  vi.useFakeTimers();
  const resize = mockHeaderResize();
  render(<Collection status="refreshing" refresh={vi.fn()} />);
  const header = screen.getByRole("banner");
  const progress = header.querySelector(".list-refresh");
  let width = 400;
  Object.defineProperty(header, "offsetWidth", { get: () => width });
  act(() => vi.advanceTimersByTime(5_000));
  expect(progress?.hasAttribute("data-narrow")).toBe(true);
  width = 480;
  resize(header);
  expect(progress?.hasAttribute("data-narrow")).toBe(false);
  const title = screen.getByRole("heading");
  Object.defineProperty(title, "scrollWidth", { value: 250 });
  resize(header);
  expect(progress?.hasAttribute("data-narrow")).toBe(true);
  expect(screen.getByText("Updating the list…").getAttribute("role")).toBe(
    "status",
  );
});

test.each(["description", "topic"])(
  "history progress yields to the channel %s above 400 px",
  (kind) => {
    vi.useFakeTimers();
    const resize = mockHeaderResize();
    const topic = kind === "topic";
    render(
      <header>
        <div className="collection-channel-menu">
          <h1>Releases</h1>
          <span
            className={
              topic
                ? "conversation-heading-description conversation-topic"
                : "conversation-heading-description"
            }
          >
            <bdi>Release dates and announcements</bdi>
          </span>
        </div>
        <ListRefresh active history language="en" />
      </header>,
    );
    const header = screen.getByRole("banner");
    const progress = header.querySelector(".list-refresh");
    const text = screen.getByText("Release dates and announcements");
    const ellipsis = topic ? text : text.parentElement;
    let width = 474;
    Object.defineProperty(header, "offsetWidth", { get: () => width });
    Object.defineProperty(ellipsis, "scrollWidth", { value: 300 });
    Object.defineProperty(ellipsis, "clientWidth", {
      get: () => width - (progress?.hasAttribute("data-narrow") ? 100 : 196),
    });
    act(() => vi.advanceTimersByTime(5000));
    expect(progress?.hasAttribute("data-narrow")).toBe(true);
    width = 520;
    resize(header);
    expect(progress?.hasAttribute("data-narrow")).toBe(false);
  },
);

test("nested progress uses the full header breakpoint and checks the title inside the row", () => {
  vi.useFakeTimers();
  const resize = mockHeaderResize();
  const view = render(
    <header>
      <div>
        <h2>Search results</h2>
        <ListRefresh language="en" active />
      </div>
    </header>,
  );
  const header = screen.getByRole("banner");
  const title = screen.getByRole("heading");
  const row = title.parentElement;
  const indicator = view.container.querySelector(".list-refresh");
  let width = 420;
  Object.defineProperty(header, "offsetWidth", { get: () => width });
  Object.defineProperty(row, "offsetWidth", { value: 387 });
  act(() => vi.advanceTimersByTime(5000));
  expect(indicator?.hasAttribute("data-narrow")).toBe(false);
  width = 400;
  resize(header);
  expect(indicator?.hasAttribute("data-narrow")).toBe(true);
});

test.each(["channel", "collection", "pane", "search"])(
  "refresh preserves a renamed %s subtitle without restarting its clock",
  async (kind) => {
    vi.useFakeTimers();
    const resize = mockHeaderResize();
    const panel = (subtitle: string) => {
      const progress = <ListRefresh language="en" active />;
      if (kind === "collection")
        return (
          <CollectionHeader
            icon={null}
            caption={subtitle}
            closeLabel="Close collection"
            close={vi.fn()}
            compact={false}
            progress={progress}
          >
            <h2>Mentions</h2>
          </CollectionHeader>
        );
      if (kind === "pane")
        return (
          <header>
            <div className="panel-heading">
              <h1>Directory</h1>
              <p className="panel-heading__detail">{subtitle}</p>
            </div>
            {progress}
          </header>
        );
      if (kind === "search")
        return (
          <header>
            <div className="search-drawer-heading">
              <h2>Results</h2>
              <p>{subtitle}</p>
            </div>
            {progress}
          </header>
        );
      return (
        <ContextPanelHeader
          id="bookmarks"
          title="Channel bookmarks"
          subtitle={subtitle}
          progress={progress}
        />
      );
    };
    const view = render(panel("Releases"));
    const header = screen.getByRole("banner");
    const name = screen.getByText("Releases");
    const indicator = header.querySelector(".list-refresh");
    Object.defineProperty(header, "offsetWidth", { value: 479 });
    Object.defineProperty(name, "scrollWidth", {
      get: () => (name.textContent === "Releases" ? 65 : 324),
    });
    let available = 278;
    Object.defineProperty(name, "clientWidth", { get: () => available });
    act(() => vi.advanceTimersByTime(5_000));
    expect(indicator?.hasAttribute("data-narrow")).toBe(false);
    await act(async () =>
      view.rerender(
        panel("Release coordination and weekly operations reviews with us"),
      ),
    );
    expect(indicator?.hasAttribute("data-visible")).toBe(true);
    expect(indicator?.hasAttribute("data-narrow")).toBe(true);
    available = 324;
    resize(header);
    expect(indicator?.hasAttribute("data-narrow")).toBe(false);
  },
);

test("returning immediately from Channels never shows the previous refresh fade", () => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: true }),
  );
  const panel = (visible: boolean) => (
    <PaneVisible value={visible}>
      <header>
        <ListRefresh active language="en" />
      </header>
    </PaneVisible>
  );
  const view = render(panel(true));
  const header = screen.getByRole("banner");
  const indicator = header.querySelector(".list-refresh");
  const animation = {
    effect: { getComputedTiming: () => ({ progress: 1 }) },
    cancel: vi.fn(),
  };
  Object.defineProperty(indicator, "animate", { value: () => animation });
  act(() => vi.advanceTimersByTime(5300));
  expect(screen.getByText("Updating the list…")).toBeTruthy();
  view.rerender(panel(false));
  view.rerender(panel(true));
  expect(header.querySelector("[data-fading], [data-visible]")).toBeNull();
  act(() => vi.advanceTimersByTime(4999));
  expect(screen.queryByText("Updating the list…")).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.getByText("Updating the list…")).toBeTruthy();
});

test("refresh adapts to Expand and translations at fixed pane width without restarting the fade", () => {
  vi.useFakeTimers();
  const resize = mockHeaderResize();
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: true }),
  );
  const panel = (language: "en" | "ru") => (
    <ContextPanelHeader
      id="pins"
      title={language === "en" ? "Pinned messages" : "Закреплённые сообщения"}
      progress={<ListRefresh language={language} active />}
      close={{ label: "Close", run: vi.fn() }}
    />
  );
  const view = render(panel("en"));
  const header = screen.getByRole("banner");
  const title = screen.getByText("Pinned messages");
  const actions = screen.getByRole("button").parentElement;
  const indicator = header.querySelector(".list-refresh");
  const animate = vi.fn(() => ({ cancel: vi.fn() }));
  Object.defineProperty(indicator, "animate", { value: animate });
  Object.defineProperty(header, "offsetWidth", { value: 401 });
  let available = 140;
  Object.defineProperty(title, "clientWidth", { get: () => available });
  Object.defineProperty(title, "scrollWidth", {
    get: () => (title.textContent === "Pinned messages" ? 140 : 222),
  });
  act(() => vi.advanceTimersByTime(5_000));
  expect(indicator?.hasAttribute("data-narrow")).toBe(false);
  // A wrapping title can lose a line of space without horizontal overflow.
  title.style.lineHeight = "20px";
  Object.defineProperty(title, "clientHeight", {
    value: 40,
    configurable: true,
  });
  resize(header);
  expect(indicator?.hasAttribute("data-narrow")).toBe(true);
  Object.defineProperty(title, "clientHeight", { value: 20 });
  available = 137;
  resize(actions);
  expect(indicator?.hasAttribute("data-narrow")).toBe(true);
  available = 140;
  resize(actions);
  expect(indicator?.hasAttribute("data-narrow")).toBe(false);
  view.rerender(panel("ru"));
  expect(indicator?.hasAttribute("data-narrow")).toBe(true);
  view.rerender(panel("en"));
  expect(indicator?.hasAttribute("data-narrow")).toBe(false);
  expect(animate).toHaveBeenCalledOnce();
});

test.each([true, false])(
  "ends refresh at the current opacity (motion enabled: %s)",
  (motion) => {
    vi.useFakeTimers();
    const resize = mockHeaderResize();
    vi.stubGlobal("matchMedia", () =>
      Object.assign(new EventTarget(), { matches: motion }),
    );
    const view = render(<Collection status="refreshing" refresh={vi.fn()} />);
    const indicator = view.container.querySelector(".list-refresh");
    const header = screen.getByRole("banner");
    let width = 414;
    Object.defineProperty(header, "offsetWidth", { get: () => width });
    const animation = {
      effect: { getComputedTiming: () => ({ progress: 0.35 }) },
      cancel: vi.fn(),
      onfinish: () => {},
    };
    const animate = vi.fn(() => animation);
    Object.defineProperty(indicator, "animate", { value: animate });
    act(() => vi.advanceTimersByTime(5_000));
    view.rerender(<Collection status="ready" refresh={vi.fn()} />);
    expect(screen.queryByText("Updating the list…")).toBeNull();
    expect(indicator?.hasAttribute("data-fading")).toBe(motion);
    if (motion) {
      expect(animate).toHaveBeenNthCalledWith(
        1,
        { opacity: [0, 1] },
        expect.objectContaining({ duration: 240 }),
      );
      expect(animate).toHaveBeenNthCalledWith(
        2,
        { opacity: [0.35, 0] },
        expect.objectContaining({ duration: 160 }),
      );
      expect(indicator?.hasAttribute("data-narrow")).toBe(false);
      width = 320;
      resize(header);
      expect(indicator?.hasAttribute("data-narrow")).toBe(true);
      act(() => animation.onfinish());
      expect(indicator?.hasAttribute("data-fading")).toBe(false);
    } else expect(animate).not.toHaveBeenCalled();
  },
);

test("resizing an open collection keeps focus on its close or back button", () => {
  const header = (compact: boolean) => (
    <CollectionHeader
      icon={null}
      caption="Team"
      closeLabel="Close collection"
      close={vi.fn()}
      compact={compact}
      progress={<ListRefresh language="en" active={false} />}
    >
      <h2>Mentions</h2>
    </CollectionHeader>
  );
  const view = render(header(false));
  const close = screen.getByRole("button", { name: "Close collection" });
  close.focus();
  view.rerender(header(true));
  expect(document.activeElement).toBe(close);
  view.rerender(header(false));
  expect(document.activeElement).toBe(close);
});

test.each(["enter", "visible", "exit"])(
  "enabling reduced motion during %s cancels progress fades",
  (phase) => {
    vi.useFakeTimers();
    mockHeaderResize();
    const preference = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal("matchMedia", () => preference);
    const view = render(<Collection status="refreshing" refresh={vi.fn()} />);
    const indicator = view.container.querySelector(".list-refresh");
    const animate = vi.fn(() => ({
      effect: {
        getComputedTiming: () => ({ progress: phase === "enter" ? 0.25 : 1 }),
      },
      cancel: vi.fn(),
    }));
    Object.defineProperty(indicator, "animate", { value: animate });
    act(() => vi.advanceTimersByTime(5_000));
    const finish = () =>
      view.rerender(<Collection status="ready" refresh={vi.fn()} />);
    if (phase === "exit") finish();
    preference.matches = false;
    act(() => {
      preference.dispatchEvent(new Event("change"));
    });
    expect(animate.mock.results.at(-1)?.value.cancel).toHaveBeenCalled();
    if (phase !== "exit") finish();
    expect(animate).toHaveBeenCalledTimes(phase === "exit" ? 2 : 1);
    expect(indicator?.hasAttribute("data-fading")).toBe(false);
  },
);

test("the header retry keeps its description when only the warning icon fits", () => {
  const resize = mockHeaderResize();
  render(
    <ContextPanelHeader
      id="members"
      title="Members"
      subtitle="# Releases"
      progress={
        <ChannelListRetry
          button={{ current: null }}
          running={false}
          read={vi.fn()}
          language="en"
        />
      }
    />,
  );
  const header = screen.getByRole("banner");
  const button = screen.getByRole("button", { name: "Try again" });
  const reason = screen.getByText("Update failed: no response");
  const feedback = button.parentElement;
  let width = 390;
  Object.defineProperty(header, "offsetWidth", { get: () => width });
  resize(header);
  expect(feedback?.hasAttribute("data-narrow")).toBe(true);
  expect(button.getAttribute("aria-describedby")).toBe(reason.id);
  width = 480;
  resize(header);
  expect(feedback?.hasAttribute("data-narrow")).toBe(false);
  expect(button.getAttribute("aria-describedby")).toBe(reason.id);
  Object.defineProperty(screen.getByText("# Releases"), "scrollWidth", {
    value: 300,
  });
  resize(header);
  expect(feedback?.hasAttribute("data-narrow")).toBe(true);
});
