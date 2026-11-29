import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  type ComposerEmojiAccount,
  ComposerEmojiPicker,
} from "./ComposerEmojiPicker.tsx";
import "./workspace-dom.test-utils.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("preserves the browse position and selection while a late page arrives during IME search", async () => {
  const intersections = new Map<Element, () => void>();
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: HTMLElement) {
        intersections.set(target, () => {
          const rect = target.getBoundingClientRect();
          this.callback(
            [
              {
                target,
                isIntersecting: true,
                boundingClientRect: rect,
                intersectionRatio: 1,
                intersectionRect: rect,
                rootBounds: null,
                time: 0,
              },
            ],
            this as unknown as IntersectionObserver,
          );
        });
      }
      disconnect() {}
    },
  );
  type Catalog = Awaited<
    ReturnType<ComposerEmojiAccount["readCustomEmojiPage"]>
  >;
  function emoji(index: number, name = `server_emoji_${index}`) {
    return {
      id: String(index).padStart(26, "0"),
      name,
      creatorId: "u".repeat(26),
      createAt: 1,
      updateAt: 1,
      deleteAt: 0,
    };
  }
  let finishPage!: (answer: Catalog) => void;
  const secondPage = new Promise<Catalog>((resolve) => {
    finishPage = resolve;
  });
  const account = {
    readRecentEmoji: vi
      .fn<ComposerEmojiAccount["readRecentEmoji"]>()
      .mockResolvedValue([]),
    rememberRecentEmoji: vi
      .fn<ComposerEmojiAccount["rememberRecentEmoji"]>()
      .mockResolvedValue(),
    readCustomEmojiPage: vi
      .fn<ComposerEmojiAccount["readCustomEmojiPage"]>()
      .mockResolvedValueOnce({
        kind: "ready",
        emoji: Array.from({ length: 48 }, (_, i) => emoji(i)),
      })
      .mockReturnValueOnce(secondPage),
    searchCustomEmoji: vi
      .fn<ComposerEmojiAccount["searchCustomEmoji"]>()
      .mockResolvedValue({ kind: "ready", emoji: [emoji(49, "late_match")] }),
    readCustomEmojiImage: vi
      .fn<ComposerEmojiAccount["readCustomEmojiImage"]>()
      .mockResolvedValue({ kind: "missing" }),
  };
  const close = vi.fn();
  const anchor = document.createElement("button");
  render(
    <ComposerEmojiPicker
      account={account}
      anchor={anchor}
      keyboard
      language="en"
      close={close}
    />,
  );
  const combobox = screen.getByRole<HTMLInputElement>("combobox");
  const scroll = screen
    .getByRole("grid")
    .closest<HTMLElement>(".composer-emoji-scroll");
  if (!scroll) throw Error("Picker scroller not mounted");
  Object.defineProperties(scroll, {
    clientWidth: { value: 346 },
    clientHeight: { value: 230 },
  });
  act(() => window.dispatchEvent(new Event("resize")));
  scroll.scrollTop = 260;
  fireEvent.scroll(scroll);
  const selection = await screen.findByRole("gridcell", {
    name: "server_emoji_40",
  });
  const end = scroll.querySelector(
    '[data-category="custom"] .composer-emoji-pagination',
  );
  if (!end) throw Error("Custom catalog boundary not mounted");
  await waitFor(() => expect(intersections.has(end)).toBe(true));
  fireEvent.pointerMove(selection, { clientX: 15, clientY: 25 });
  scroll.scrollTop = 260;
  fireEvent.scroll(scroll);
  expect(combobox.getAttribute("aria-activedescendant")).toBe(selection.id);
  act(() => {
    intersections.get(end)?.();
    intersections.get(end)?.();
  });
  expect(
    account.readCustomEmojiPage.mock.calls.map(([page]) => page.page),
  ).toEqual([0, 1]);
  expect(account.readCustomEmojiImage).not.toHaveBeenCalled();

  fireEvent.compositionStart(combobox);
  fireEvent.change(combobox, { target: { value: "LATE" } });
  fireEvent.keyDown(combobox, { key: "Enter", isComposing: true });
  expect(account.searchCustomEmoji).not.toHaveBeenCalled();
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(close).not.toHaveBeenCalled();
  expect(combobox.getAttribute("aria-activedescendant")).toBe(selection.id);
  fireEvent.compositionEnd(combobox, { data: "LATE" });
  await screen.findByRole("gridcell", { name: "late_match" });
  expect(account.searchCustomEmoji).toHaveBeenCalledExactlyOnceWith(
    "late",
    expect.any(AbortSignal),
  );
  expect(scroll.scrollTop).toBe(0);
  await act(async () =>
    finishPage({ kind: "ready", emoji: [emoji(47), emoji(48)] }),
  );
  expect(
    screen.queryByRole("gridcell", { name: "server_emoji_48" }),
  ).toBeNull();
  expect(screen.getByRole("gridcell", { name: "late_match" })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  const added = await screen.findByRole("gridcell", {
    name: "server_emoji_48",
  });
  expect(screen.queryByRole("gridcell", { name: "late_match" })).toBeNull();
  expect(scroll.scrollTop).toBe(260);
  expect(combobox.getAttribute("aria-activedescendant")).toBe(selection.id);
  expect(document.activeElement).toBe(combobox);
  fireEvent.pointerMove(added, { clientX: 15, clientY: 25 });
  expect(combobox.getAttribute("aria-activedescendant")).toBe(selection.id);
  fireEvent.pointerMove(added, { clientX: 16, clientY: 25 });
  expect(combobox.getAttribute("aria-activedescendant")).toBe(added.id);
  expect(account.readCustomEmojiPage).toHaveBeenCalledTimes(2);
  expect(account.readCustomEmojiImage).not.toHaveBeenCalled();
});

test("reads account history as recorded and applies the preferred tone without replacing explicit search matches", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const account = {
    readRecentEmoji: vi
      .fn<ComposerEmojiAccount["readRecentEmoji"]>()
      .mockResolvedValue([
        { kind: "standard", name: "thumbsup" },
        { kind: "custom", id: "c".repeat(26), name: "from_history" },
      ]),
    rememberRecentEmoji: vi
      .fn<ComposerEmojiAccount["rememberRecentEmoji"]>()
      .mockResolvedValue(),
    readCustomEmojiPage: vi
      .fn<ComposerEmojiAccount["readCustomEmojiPage"]>()
      .mockResolvedValue({ kind: "disabled" }),
    searchCustomEmoji: vi
      .fn<ComposerEmojiAccount["searchCustomEmoji"]>()
      .mockResolvedValue({ kind: "ready", emoji: [] }),
    readCustomEmojiImage: vi
      .fn<ComposerEmojiAccount["readCustomEmojiImage"]>()
      .mockResolvedValue({ kind: "missing" }),
  };
  const close = vi.fn(() => true);
  render(
    <ComposerEmojiPicker
      account={account}
      anchor={document.createElement("button")}
      keyboard
      language="en"
      tone="1F3FF"
      close={close}
    />,
  );
  const history = within(screen.getByRole("rowgroup", { name: "Recent" }));
  expect(
    (await history.findByRole("gridcell", { name: "+1" })).textContent,
  ).toBe("👍");
  expect(history.getByRole("gridcell", { name: "from_history" })).toBeTruthy();
  expect(history.queryByText("Emoji you use will appear here.")).toBeNull();
  const search = screen.getByRole("combobox");
  fireEvent.change(search, { target: { value: "thumbsup" } });
  const preferred = await screen.findByRole("gridcell", {
    name: "+1_dark_skin_tone",
  });
  expect(preferred.textContent).toContain("👍🏿");
  expect(search.getAttribute("aria-activedescendant")).toBe(preferred.id);
  fireEvent.change(search, { target: { value: "thumbsup_light_skin_tone" } });
  const exact = await screen.findByRole("gridcell", {
    name: "+1_light_skin_tone",
  });
  expect(exact.textContent).toContain("👍🏻");
  fireEvent.keyDown(search, { key: "Enter" });
  const reference = { kind: "standard", name: "+1_light_skin_tone" };
  expect(close).toHaveBeenCalledExactlyOnceWith({ text: "👍🏻", reference });
  await waitFor(() =>
    expect(account.rememberRecentEmoji).toHaveBeenCalledExactlyOnceWith(
      reference,
    ),
  );
});
