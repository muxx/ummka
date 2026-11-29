import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { EmojiPaletteDialog } from "./EmojiPaletteDialog.tsx";
import "./workspace-dom.test-utils.ts";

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
      composing={false}
    >
      <input ref={search} aria-label="Find emoji" />
    </EmojiPaletteDialog>
  );
}

function environment(compact: boolean, width: number, height: number) {
  const viewport = Object.assign(new EventTarget(), {
    width,
    height,
    offsetLeft: 0,
    offsetTop: 0,
  });
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: compact })),
  );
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

test("opens the phone sheet without focusing search and follows the visual viewport", () => {
  const viewport = environment(true, 320, 740);
  const anchor = document.createElement("button");
  render(<Scene anchor={anchor} keyboard={false} close={vi.fn()} />);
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
  const outside = { clientX: 420, clientY: 120 };
  fireEvent.pointerDown(screen.getByRole("textbox"), {
    clientX: 30,
    clientY: 80,
  });
  fireEvent.click(picker, outside);
  expect(close).not.toHaveBeenCalled();
  fireEvent.pointerDown(picker, outside);
  fireEvent.pointerCancel(picker, outside);
  fireEvent.click(picker, outside);
  expect(close).not.toHaveBeenCalled();
  fireEvent.pointerDown(picker, outside);
  fireEvent.click(picker, outside);
  expect(close).toHaveBeenCalledTimes(1);
});
