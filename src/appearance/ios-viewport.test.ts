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

test("a narrow iPad window keeps one reading header before and during typing", () => {
  const { controller, viewport } = scope();
  try {
    vi.stubGlobal("innerHeight", 481);
    for (const height of [481, 210, 481]) {
      viewport.height = height;
      viewport.dispatchEvent(new Event("resize"));
      expect(root.hasAttribute("data-ios-low")).toBe(true);
      expect(root.hasAttribute("data-ios-keyboard")).toBe(height === 210);
    }
  } finally {
    controller.abort();
  }
});

test("the visible frame corrects stale keyboard offsets while opening and after app switching", () => {
  const { viewport, controller } = scope();
  const element = document.createElement("section");
  element.className = "channels-frame";
  document.body.append(element);
  let pan = 0;
  let next: FrameRequestCallback | undefined;
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    next = fn;
    return 7;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  element.getBoundingClientRect = () =>
    new DOMRect(
      0,
      (parseFloat(root.style.getPropertyValue("--ios-fixed-top")) || 0) - pan,
      393,
      460,
    );
  try {
    viewport.height = 460;
    viewport.offsetTop = 262;
    viewport.dispatchEvent(new Event("resize"));
    expect(element.getBoundingClientRect().top).toBe(0);
    // App activation can precede a silent change to the WebView pan.
    viewport.offsetTop = 0;
    document.dispatchEvent(new Event("visibilitychange"));
    next?.(0);
    pan = 288;
    next?.(150);
    expect(element.getBoundingClientRect().top).toBe(0);
    pan = 0;
    next?.(300);
    expect(element.getBoundingClientRect().top).toBe(0);
    viewport.height = 844;
    viewport.dispatchEvent(new Event("resize"));
    expect(geometry()).toEqual([false, "", ""]);
  } finally {
    controller.abort();
    element.remove();
  }
});

test("iOS focuses only a tapped docked draft before WebKit can pan the window", () => {
  const { controller, viewport } = scope();
  const box = document.createElement("div");
  const field = document.createElement("textarea");
  box.append(field);
  document.body.append(box);
  const focus = vi.spyOn(field, "focus");
  const fire = (
    type: string,
    clientY = 0,
    pointerType = "touch",
    isPrimary = true,
  ) =>
    field.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerType,
        isPrimary,
        clientY,
      }),
    );
  const tap = (pointerType = "touch", isPrimary = true) => {
    fire("pointerdown", 0, pointerType, isPrimary);
    return fire("pointerup", 1, pointerType, isPrimary);
  };
  try {
    tap();
    box.className = "draft-box";
    tap("mouse");
    tap("touch", false);
    for (const type of ["pointercancel", "pointermove"]) {
      fire("pointerdown");
      fire(type, 20);
      fire("pointerup");
    }
    fire("pointerdown");
    fire("pointerup", 20);
    expect(focus).not.toHaveBeenCalled();
    expect(tap()).toBe(true);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    tap();
    expect(focus).toHaveBeenCalledTimes(1);
    const scroll = vi.fn();
    vi.stubGlobal("scrollTo", scroll);
    vi.stubGlobal("scrollY", 396);
    viewport.height = 448;
    viewport.dispatchEvent(new Event("resize"));
    expect(scroll).not.toHaveBeenCalled();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(scroll).toHaveBeenCalledWith(0, 0);
    viewport.scale = 2;
    viewport.dispatchEvent(new Event("scroll"));
    expect(scroll).toHaveBeenCalledTimes(1);
    controller.abort();
    field.blur();
    tap();
    expect(focus).toHaveBeenCalledTimes(1);
  } finally {
    controller.abort();
    box.remove();
  }
});

test("foreground correction covers the animation following a late first frame and then stops", () => {
  const { controller, viewport } = scope();
  const box = document.createElement("div");
  box.className = "draft-box";
  const field = document.createElement("textarea");
  box.append(field);
  document.body.append(box);
  const hidden = vi.spyOn(document, "hidden", "get");
  const clock = vi.spyOn(performance, "now");
  const scroll = vi.fn();
  vi.stubGlobal("scrollTo", scroll);
  let frame: FrameRequestCallback | undefined;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frame = callback;
    return 7;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    frame = undefined;
  });
  const paint = (time: number) => {
    clock.mockReturnValue(time);
    const callback = frame;
    frame = undefined;
    callback?.(time);
  };
  try {
    field.focus();
    viewport.height = 448;
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    viewport.height = 844;
    expect(frame).toBeUndefined();
    clock.mockReturnValue(100);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    paint(950);
    // WebKit can silently finish restoring a docked keyboard and pan
    // the document after rendering the first foreground frame.
    viewport.height = 448;
    vi.stubGlobal("scrollY", 396);
    paint(1100);
    expect(geometry()).toEqual([true, "0px", "448px"]);
    expect(scroll).toHaveBeenCalledWith(0, 0);
    scroll.mockClear();
    paint(1500);
    expect(frame).toBeUndefined();
    window.dispatchEvent(new Event("scroll"));
    expect(scroll).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field);
  } finally {
    controller.abort();
    hidden.mockRestore();
    clock.mockRestore();
    box.remove();
  }
});
