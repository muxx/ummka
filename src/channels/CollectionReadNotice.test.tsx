import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import "./workspace-dom.test-utils.ts";
import { useRef } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { ChannelListRetry } from "./ChannelListState.tsx";
import { CollectionHeader } from "./CollectionHeader.tsx";
import {
  type CollectionKind,
  useCollectionReadNotice,
} from "./CollectionReadNotice.tsx";
import { CollectionScroll } from "./CollectionScroll.tsx";
import { ContextPanelHeader } from "./ContextPanelHeader.tsx";
import { ListRefresh } from "./ListLoading.tsx";
import { PaneVisible } from "./pane-visible.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function Collection({
  status,
  refresh,
  kind = "all",
  online = true,
  hasResponse = true,
}: {
  kind?: CollectionKind;
  online?: boolean;
  hasResponse?: boolean;
  status: string;
  refresh: () => void;
}) {
  const list = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { progress, notice } = useCollectionReadNotice({
    kind,
    status,
    hasResponse,
    online,
    language: "en",
    list,
    heading,
    refresh,
  });
  return (
    <>
      <header>
        <h2 ref={heading}>Saved messages</h2>
        {progress}
      </header>
      <CollectionScroll pane={list} label="Messages">
        {notice}
        <button type="button" data-collection-post="saved">
          Preserved message
        </button>
      </CollectionScroll>
    </>
  );
}

test.each(["all", "pins", "mentions", "reactions"] as const)(
  "keeps %s rows fixed with one immediate retry and a delayed background refresh",
  (kind) => {
    vi.useFakeTimers();
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(850);
    mockHeaderResize();
    const refresh = vi.fn();
    const panel = (status: string) => (
      <Collection kind={kind} status={status} refresh={refresh} />
    );
    const view = render(panel("ready"));
    const row = screen.getByRole("button", { name: "Preserved message" });
    const region = screen.getByRole("region", { name: "Messages" });
    row.focus();
    view.rerender(panel("refreshing"));
    act(() => vi.advanceTimersByTime(4_999));
    expect(screen.queryByText("Updating the list…")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(
      screen.getByText("Updating the list…").closest("header"),
    ).toBeTruthy();
    view.rerender(panel("network"));
    expect(document.activeElement).toBe(row);
    expect(region.querySelector(".panel-state")).toBeNull();
    const retry = screen.getByRole("button", { name: /Retry update:/ });
    expect(retry.closest("header")).toBeTruthy();
    fireEvent.click(retry);
    view.rerender(panel("refreshing"));
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(retry);
    act(() => vi.advanceTimersByTime(5_000));
    expect(refresh).toHaveBeenCalledOnce();
    expect(screen.queryByText("Updating the list…")).toBeNull();
    view.rerender(panel("ready"));
    expect(screen.getByRole("button", { name: "Preserved message" })).toBe(row);
    expect(document.activeElement).toBe(region);
  },
);

test.each([true, false])(
  "keeps Retry on repeat failure only if focus stayed on the action (%s)",
  (stayed) => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(850);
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

test.each(["all", "pins", "mentions", "reactions"] as const)(
  "compact %s distinguishes a connection failure from a server error",
  (kind) => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(320);
    const panel = (status: string) => (
      <Collection kind={kind} status={status} refresh={vi.fn()} />
    );
    const view = render(panel("network"));
    fireEvent.click(screen.getByRole("button", { name: "No connection" }));
    expect(screen.getByRole("dialog", { name: "No connection" })).toBeTruthy();
    view.rerender(panel("unknown"));
    expect(
      screen.getByRole("dialog", { name: "Couldn’t update the list" }),
    ).toBeTruthy();
  },
);

test.each(["mentions", "reactions"] as const)(
  "a generic %s failure has the same reason in speech and details",
  (kind) => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(320);
    render(<Collection kind={kind} status="unknown" refresh={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toMatch(
      /couldn’t update\. Showing the previous response$/,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Couldn’t update the list" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Couldn’t update the list" }),
    ).toBeTruthy();
  },
);

test.each(["toggleAttribute", "ResizeObserver"])(
  "compact retry opens without %s",
  (api) => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(320);
    const retry = vi.fn();
    const original = Element.prototype.toggleAttribute;
    if (api === "ResizeObserver") vi.stubGlobal(api, undefined);
    else Reflect.deleteProperty(Element.prototype, api);
    try {
      render(<Collection kind="all" status="unknown" refresh={retry} />);
      fireEvent.click(
        screen.getByRole("button", { name: "Couldn’t update the list" }),
      );
      fireEvent(window, new Event("resize"));
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(retry).toHaveBeenCalledOnce();
    } finally {
      Element.prototype.toggleAttribute = original;
    }
  },
);

test("resizing an open warning without ResizeObserver preserves the compact action", () => {
  vi.stubGlobal("ResizeObserver", undefined);
  const width = vi
    .spyOn(HTMLElement.prototype, "offsetWidth", "get")
    .mockReturnValue(850);
  render(<Collection status="unknown" refresh={vi.fn()} />);
  const retry = screen.getByRole("button", { name: /Retry update:/ });
  retry.focus();
  width.mockReturnValue(320);
  fireEvent(window, new Event("resize"));
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Couldn’t update the list" }),
  );
  expect(screen.queryByRole("button", { name: /Retry update:/ })).toBeNull();
  width.mockReturnValue(850);
  fireEvent(window, new Event("resize"));
  expect(screen.getByRole("button", { name: /Retry update:/ })).toBe(retry);
});

test.each([true, false])(
  "dismissing the dialog does not repeat the live result (retry %s)",
  (retry) => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(320);
    const panel = (status: string) => (
      <Collection status={status} refresh={vi.fn()} />
    );
    const view = render(panel("unknown"));
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("couldn’t update");
    fireEvent.click(
      screen.getByRole("button", { name: "Couldn’t update the list" }),
    );
    if (retry) {
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      view.rerender(panel("refreshing"));
      view.rerender(panel("storage"));
      expect(
        screen.getByRole("dialog", {
          name: "Couldn’t read the list on this device",
        }),
      ).toBeTruthy();
    }
    expect(status.textContent).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(status.textContent).toBe("");
    view.rerender(panel("refreshing"));
    view.rerender(panel("unknown"));
    expect(status.textContent).toContain("couldn’t update");
  },
);

test("the compact retry stays available after storage failure and closes on success", () => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(320);
  const retry = vi.fn();
  const panel = (status: string) => (
    <Collection kind="reactions" status={status} refresh={retry} />
  );
  const view = render(panel("unknown"));
  const info = screen.getByRole("button", { name: "Couldn’t update the list" });
  info.focus();
  fireEvent.click(info);
  const action = screen.getByRole("button", { name: "Try again" });
  fireEvent.click(action);
  view.rerender(panel("refreshing"));
  fireEvent.click(action);
  expect(retry).toHaveBeenCalledOnce();
  view.rerender(panel("storage"));
  expect(action.getAttribute("aria-disabled")).toBeNull();
  expect(screen.getByRole("dialog").textContent).toContain(
    "Showing previous results.",
  );
  expect(
    screen
      .getAllByRole("status")
      .map((el) => el.textContent)
      .join(""),
  ).toBe("");
  fireEvent.click(action);
  view.rerender(panel("refreshing"));
  view.rerender(panel("ready"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("Reactions updated").getAttribute("role")).toBe(
    "status",
  );
  expect(retry).toHaveBeenCalledTimes(2);
});

test("offline and hidden panels do not offer a stale request or announce a false success", () => {
  const panel = (visible: boolean, online: boolean, status: string) => (
    <PaneVisible.Provider value={visible}>
      <Collection
        kind="mentions"
        status={status}
        online={online}
        refresh={vi.fn()}
      />
    </PaneVisible.Provider>
  );
  const view = render(panel(true, true, "network"));
  expect(view.container.querySelector("header .channel-refresh")).toBeTruthy();
  for (const props of [
    [false, true, "network"],
    [true, false, "network"],
    [true, false, "refreshing"],
    [true, false, "ready"],
  ] as const) {
    view.rerender(panel(props[0], props[1], props[2]));
    expect(view.container.querySelector(".channel-refresh")).toBeNull();
    expect(
      screen
        .getAllByRole("status")
        .map((el) => el.textContent)
        .join(""),
    ).toBe("");
  }
});

test.each(["all", "pins", "mentions", "reactions"] as const)(
  "keeps %s first-read errors inside the list",
  (kind) => {
    const retry = vi.fn();
    render(
      <Collection
        kind={kind}
        status="network"
        hasResponse={false}
        refresh={retry}
      />,
    );
    const button = screen.getByRole("button", { name: "Try again" });
    expect(button.closest(".collection-rows")).toBeTruthy();
    fireEvent.click(button);
    expect(retry).toHaveBeenCalledOnce();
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
