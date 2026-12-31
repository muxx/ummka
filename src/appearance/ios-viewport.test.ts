import { afterEach, expect, test, vi } from "vitest";
import { observeIosViewport } from "./ios-viewport";

const root = document.documentElement;
const scope = () => {
  const controller = new AbortController();
  const viewport = Object.assign(new EventTarget(), {
    height: 844,
    pageTop: 0,
    offsetTop: 0,
    scale: 1,
  });
  vi.stubGlobal("visualViewport", viewport);
  vi.stubGlobal("innerHeight", 844);
  observeIosViewport(window, controller.signal);
  return { viewport, controller };
};
afterEach(() => {
  vi.unstubAllGlobals();
  root.removeAttribute("data-ios-keyboard");
  root.style.removeProperty("--ios-visible-height");
  root.style.removeProperty("--ios-fixed-top");
});
const geometry = () => [
  root.hasAttribute("data-ios-keyboard"),
  root.style.getPropertyValue("--ios-fixed-top"),
  root.style.getPropertyValue("--ios-visible-height"),
];
test("docked keyboard follows focus panning without reserving space when it closes", () => {
  const { viewport, controller } = scope();
  try {
    expect(geometry()).toEqual([false, "", ""]);
    viewport.height = 510.5;
    viewport.dispatchEvent(new Event("resize"));
    expect(geometry()).toEqual([true, "0px", "510.5px"]);
    viewport.pageTop = 127;
    viewport.offsetTop = 60;
    viewport.dispatchEvent(new Event("scroll"));
    expect(geometry()).toEqual([true, "60px", "510.5px"]);
    viewport.offsetTop = 350;
    viewport.pageTop = 350;
    window.dispatchEvent(new Event("scroll"));
    expect(geometry()).toEqual([true, "333.5px", "510.5px"]);
    viewport.height = 844;
    viewport.dispatchEvent(new Event("resize"));
    expect(root.style.getPropertyValue("--ios-fixed-top")).toBe("");
    expect(geometry()).toEqual([false, "", ""]);
  } finally {
    controller.abort();
  }
});
test("the keyboard can shrink both innerHeight and the visual viewport", () => {
  const { viewport, controller } = scope();
  const layout = vi.spyOn(root, "clientHeight", "get").mockReturnValue(844);
  try {
    vi.stubGlobal("innerHeight", 448);
    viewport.height = 448;
    viewport.dispatchEvent(new Event("resize"));
    expect(geometry()).toEqual([true, "0px", "448px"]);
    layout.mockReturnValue(448);
    window.dispatchEvent(new Event("resize"));
    expect(geometry()).toEqual([false, "", ""]);
  } finally {
    layout.mockRestore();
    controller.abort();
  }
});

test("rotation, zoom and teardown leave no stale keyboard offset", () => {
  const { viewport, controller } = scope();
  viewport.height = 280;
  viewport.pageTop = -5;
  vi.stubGlobal("innerHeight", 390);
  window.dispatchEvent(new Event("resize"));
  expect(geometry()).toEqual([true, "0px", "280px"]);
  viewport.scale = 1.5;
  viewport.dispatchEvent(new Event("resize"));
  expect(geometry()).toEqual([false, "", ""]);
  viewport.scale = 1;
  viewport.dispatchEvent(new Event("resize"));
  expect(root.hasAttribute("data-ios-keyboard")).toBe(true);
  controller.abort();
  viewport.dispatchEvent(new Event("resize"));
  window.dispatchEvent(new Event("resize"));
  expect(geometry()).toEqual([false, "", ""]);
});

test("Send can take focus without moving the editor before click", () => {
  const { viewport, controller } = scope();
  const box = document.createElement("div");
  box.className = "draft-box";
  const editor = document.createElement("textarea");
  const send = document.createElement("button");
  const search = document.createElement("input");
  box.append(editor, send, search);
  document.body.append(box);
  try {
    editor.focus();
    expect(root.dataset.iosKeyboard).toBeUndefined();
    viewport.height = 188;
    viewport.dispatchEvent(new Event("resize"));
    expect(root.dataset.iosKeyboard).toBe("composer");
    editor.blur();
    send.focus();
    viewport.dispatchEvent(new Event("scroll"));
    expect(root.dataset.iosKeyboard).toBe("composer");
    search.focus();
    expect(root.dataset.iosKeyboard).toBe("");
    editor.focus();
    expect(root.dataset.iosKeyboard).toBe("composer");
    viewport.height = 844;
    viewport.dispatchEvent(new Event("resize"));
    expect(root.dataset.iosKeyboard).toBeUndefined();
  } finally {
    controller.abort();
    box.remove();
  }
});
