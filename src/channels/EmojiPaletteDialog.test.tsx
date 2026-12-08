import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, test, vi } from "vitest";
import {
  AnchoredEmojiPalette,
  EmojiPaletteDialog,
} from "./EmojiPaletteDialog.tsx";
import "./workspace-dom.test-utils.ts";

const platform = vi.hoisted(() => ({ mobile: false }));
vi.mock("../build-platform.ts", () => ({
  get isMobile() {
    return platform.mobile;
  },
  get isAndroid() {
    return platform.mobile;
  },
}));

afterEach(cleanup);

function Scene({
  anchor,
  keyboard,
  close,
}: {
  anchor: HTMLButtonElement;
  keyboard: boolean;
  close: () => void;
}) {
  const search = useRef<HTMLInputElement>(null);
  return (
    <EmojiPaletteDialog
      title="Insert emoji"
      anchor={anchor}
      keyboard={keyboard}
      search={search}
      close={close}
      closeLabel="Close"
      composing={false}
      header={<input ref={search} aria-label="Find emoji" />}
    >
      <div>Emoji results</div>
    </EmojiPaletteDialog>
  );
}

test("the floating picker stays in the editor and claims Back before the editor", () => {
  const owner = document.createElement("dialog");
  const anchor = document.createElement("button");
  const field = document.createElement("input");
  const host = document.createElement("div");
  owner.append(anchor, host, field);
  document.body.append(owner);
  owner.showModal();
  const close = vi.fn();
  const toneBack = vi.fn();
  const editorBack = vi.fn();
  owner.addEventListener("cancel", editorBack);
  function palette(tones: boolean, keyboard = true) {
    return (
      <AnchoredEmojiPalette
        title="Choose emoji"
        anchor={anchor}
        keyboard={keyboard}
        search={search}
        composing={false}
        close={close}
        cancel={tones ? toneBack : close}
        header={<input ref={search} aria-label="Find emoji" />}
      >
        Emoji results
      </AnchoredEmojiPalette>
    );
  }
  const search = { current: null as HTMLInputElement | null };
  try {
    const view = render(palette(true), { container: host });
    expect(document.querySelectorAll("dialog[open]")).toHaveLength(1);
    expect(document.activeElement).toBe(search.current);
    const cancel = () =>
      fireEvent(owner, new Event("cancel", { cancelable: true }));
    cancel();
    expect(toneBack).toHaveBeenCalledOnce();
    expect(editorBack).not.toHaveBeenCalled();
    view.rerender(palette(false));
    cancel();
    expect(close).toHaveBeenCalledOnce();
    field.focus();
    expect(document.activeElement).toBe(field);
    environment(false, 800, 1100, true);
    view.rerender(palette(false, false));
    expect(document.activeElement).toBe(
      screen.getByRole("group", { name: "Choose emoji" }).firstElementChild,
    );
    search.current?.focus();
    expect(document.activeElement).toBe(search.current);
    view.unmount();
    cancel();
    expect(editorBack).toHaveBeenCalledOnce();
  } finally {
    owner.close();
    owner.remove();
  }
});

function environment(
  compact: boolean,
  width: number,
  height: number,
  mobile = compact,
) {
  platform.mobile = mobile;
  const viewport = Object.assign(new EventTarget(), {
    width,
    height,
    offsetLeft: 0,
    offsetTop: 0,
  });
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal("innerWidth", width);
  return viewport;
}

test("anchors the desktop picker above or below and clamps it inside the visual viewport", () => {
  const viewport = environment(false, 1180, 820);
  const anchor = document.createElement("button");
  let position = new DOMRect(1100, 718, 32, 32);
  anchor.getBoundingClientRect = () => position;
  render(<Scene anchor={anchor} keyboard close={vi.fn()} />);
  const picker = screen.getByRole("dialog", { name: "Insert emoji" });
  const search = screen.getByRole("textbox", { name: "Find emoji" });
  expect(document.activeElement).toBe(search);
  expect(picker.querySelector("h2")).toBeNull();
  expect([
    picker.style.left,
    picker.style.top,
    picker.style.width,
    picker.style.height,
  ]).toEqual(["784px", "340px", "348px", "370px"]);

  position = new DOMRect(-4, 24, 32, 32);
  viewport.height = 325;
  act(() => viewport.dispatchEvent(new Event("resize")));
  expect([picker.style.left, picker.style.top, picker.style.height]).toEqual([
    "8px",
    "64px",
    "253px",
  ]);
  expect(document.activeElement).toBe(search);
});

test("uses the available side in a short desktop window without covering its source", () => {
  environment(false, 1180, 320);
  const anchor = document.createElement("button");
  anchor.getBoundingClientRect = () => new DOMRect(350, 146, 32, 28);
  render(<Scene anchor={anchor} keyboard close={vi.fn()} />);
  const picker = screen.getByRole("dialog", { name: "Insert emoji" });
  expect(picker.hasAttribute("data-short")).toBe(true);
  expect([picker.style.top, picker.style.height]).toEqual(["8px", "130px"]);
  expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
});

test("keeps the picker anchored on compact desktop and regular iPad", () => {
  for (const [compact, width, mobile] of [
    [true, 390, false],
    [false, 834, true],
  ] as const) {
    environment(compact, width, 720, mobile);
    const anchor = document.createElement("button");
    anchor.getBoundingClientRect = () => new DOMRect(120, 560, 32, 32);
    const view = render(<Scene anchor={anchor} keyboard close={vi.fn()} />);
    const picker = screen.getByRole("dialog", { name: "Insert emoji" });
    expect(picker.hasAttribute("data-compact")).toBe(false);
    expect(picker.style.width).toBe("348px");
    expect(picker.style.left).toBe(compact ? "34px" : "120px");
    view.unmount();
  }
});

test("opens the phone sheet without focusing search and follows the visual viewport", () => {
  const viewport = environment(true, 320, 740);
  const anchor = document.createElement("button");
  const close = vi.fn();
  render(<Scene anchor={anchor} keyboard={false} close={close} />);
  const picker = screen.getByRole("dialog", { name: "Insert emoji" });
  const search = screen.getByRole("textbox", { name: "Find emoji" });
  expect(document.activeElement).toBe(picker.firstElementChild);
  expect(picker.firstElementChild?.hasAttribute("autofocus")).toBe(true);
  expect(search.hasAttribute("autofocus")).toBe(false);
  expect([picker.style.width, picker.style.height, picker.style.top]).toEqual([
    "320px",
    "370px",
    "370px",
  ]);

  search.focus();
  viewport.height = 390;
  viewport.offsetTop = 20;
  act(() => viewport.dispatchEvent(new Event("resize")));
  expect([picker.style.height, picker.style.top]).toEqual(["250px", "160px"]);
  viewport.offsetTop = 48;
  act(() => viewport.dispatchEvent(new Event("scroll")));
  expect(picker.style.top).toBe("188px");
  expect(document.activeElement).toBe(search);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(close).toHaveBeenCalledExactlyOnceWith();
});

test("dismisses via a complete backdrop press and not when an inside press ends outside", () => {
  environment(false, 1180, 820);
  const close = vi.fn();
  render(
    <Scene
      anchor={document.createElement("button")}
      keyboard={false}
      close={close}
    />,
  );
  const picker = screen.getByRole("dialog", { name: "Insert emoji" });
  picker.getBoundingClientRect = () => new DOMRect(8, 50, 348, 370);
  const outside = { clientX: 420, clientY: 120, isPrimary: true, detail: 1 };
  fireEvent.pointerDown(screen.getByRole("textbox"), {
    clientX: 30,
    clientY: 80,
    isPrimary: true,
  });
  fireEvent.pointerUp(picker, outside);
  fireEvent.click(picker, outside);
  expect(close).not.toHaveBeenCalled();
  fireEvent.pointerDown(picker, outside);
  fireEvent.pointerUp(picker, { ...outside, clientX: 30 });
  fireEvent.click(picker, outside);
  expect(close).not.toHaveBeenCalled();
  fireEvent.pointerDown(picker, outside);
  fireEvent.pointerCancel(picker, outside);
  fireEvent.click(picker, outside);
  expect(close).not.toHaveBeenCalled();
  fireEvent.pointerDown(picker, outside);
  fireEvent.pointerUp(picker, outside);
  fireEvent.click(picker, outside);
  expect(close).toHaveBeenCalledTimes(1);
});
