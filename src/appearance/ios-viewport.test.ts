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

test("the keyboard never switches the header of a full-height window", () => {
  const { viewport, controller } = scope();
  try {
    viewport.height = 188;
    viewport.dispatchEvent(new Event("resize"));
    expect(root.hasAttribute("data-ios-low")).toBe(false);
    expect(geometry()).toEqual([true, "0px", "188px"]);
    vi.stubGlobal("innerHeight", 390);
    window.dispatchEvent(new Event("resize"));
    expect(root.hasAttribute("data-ios-low")).toBe(true);
    viewport.height = 390;
    viewport.dispatchEvent(new Event("resize"));
    expect(root.hasAttribute("data-ios-low")).toBe(true);
    expect(geometry()).toEqual([false, "", ""]);
  } finally {
    controller.abort();
  }
  expect(root.hasAttribute("data-ios-low")).toBe(false);
});

test("resume remeasures the keyboard after WebKit restores the viewport silently", () => {
  const { viewport, controller } = scope();
  const hidden = vi.spyOn(document, "hidden", "get");
  let next: FrameRequestCallback | undefined;
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    next = fn;
    return 5;
  });
  const cancel = vi.fn();
  vi.stubGlobal("cancelAnimationFrame", cancel);
  try {
    viewport.height = 448;
    viewport.dispatchEvent(new Event("resize"));
    hidden.mockReturnValue(true);
    viewport.height = 844;
    viewport.dispatchEvent(new Event("resize"));
    expect(geometry()).toEqual([true, "0px", "448px"]);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(geometry()).toEqual([false, "", ""]);
    viewport.height = 430;
    viewport.offsetTop = 20;
    next?.(0);
    expect(geometry()).toEqual([true, "20px", "430px"]);
    viewport.height = 844;
    window.dispatchEvent(new Event("pageshow"));
    expect(geometry()).toEqual([false, "", ""]);
    viewport.height = 460;
    window.dispatchEvent(new Event("focus"));
    expect(geometry()).toEqual([true, "20px", "460px"]);
  } finally {
    hidden.mockRestore();
    controller.abort();
  }
  expect(cancel).toHaveBeenCalledWith(5);
  expect(geometry()).toEqual([false, "", ""]);
});
