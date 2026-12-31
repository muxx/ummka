import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { observeIosEdgeBack } from "./ios-edge-back.ts";

const root = document.documentElement;
const back = vi.fn();
let life: AbortController;
const point = (clientX: number, clientY = 200) => ({
  clientX,
  clientY,
  identifier: 1,
});
function start(x = 8, target: Element = document.body) {
  fireEvent.touchStart(target, { touches: [point(x)] });
}
function move(x: number, y = 200) {
  return fireEvent.touchMove(document.body, { touches: [point(x, y)] });
}
function finish(x = 170) {
  fireEvent.touchEnd(document.body, {
    touches: [],
    changedTouches: [point(x)],
  });
}
beforeEach(() => {
  life = new AbortController();
  root.setAttribute("data-ios-back", "");
  window.addEventListener("ummka-edge-back", back, { signal: life.signal });
  observeIosEdgeBack(window, life.signal);
});
afterEach(() => {
  life.abort();
  back.mockClear();
  root.removeAttribute("data-ios-back");
  document.body.replaceChildren();
});

test("one edge swipe commits on release and never on the way out", () => {
  start();
  expect(move(9, 202)).toBe(true);
  expect(move(170)).toBe(false);
  expect(back).not.toHaveBeenCalled();
  expect(document.querySelector(".ios-edge-back")).toBeTruthy();
  finish();
  expect(back).toHaveBeenCalledTimes(1);
  expect(document.querySelector(".ios-edge-back")).toBeNull();
});
test("the starting coordinates stay fixed when the touch object changes", () => {
  const finger = point(8);
  fireEvent.touchStart(document.body, { touches: [finger] });
  finger.clientX = 120;
  fireEvent.touchMove(document.body, { touches: [finger] });
  finish(120);
  expect(back).toHaveBeenCalledTimes(1);
});

test("a short flick uses the last 80ms, excluding initial hesitation", () => {
  const clock = vi
    .spyOn(Event.prototype, "timeStamp", "get")
    .mockReturnValue(0);
  try {
    start();
    clock.mockReturnValue(65);
    move(15);
    clock.mockReturnValue(115);
    move(16);
    clock.mockReturnValue(145);
    move(46);
    clock.mockReturnValue(150);
    finish(46);
    expect(back).toHaveBeenCalledTimes(1);

    start();
    clock.mockReturnValue(160);
    move(68);
    clock.mockReturnValue(260);
    finish(68);
    expect(back).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
  }
});

test("ordinary scrolling, controls, a short pull and a reversed drag stay put", () => {
  start(21);
  expect(move(170)).toBe(true);
  finish();
  start();
  expect(move(18, 245)).toBe(true);
  finish();
  start(8, document.body.appendChild(document.createElement("textarea")));
  move(155);
  finish();
  start();
  move(22);
  finish(22);
  start();
  move(164);
  move(100);
  finish(85);
  expect(back).not.toHaveBeenCalled();
});
test("turning vertical gives up the drag until the next touch", () => {
  start();
  expect(move(18, 201)).toBe(false);
  expect(move(18, 260)).toBe(true);
  expect(document.querySelector(".ios-edge-back")).toBeNull();
  expect(move(115, 264)).toBe(true);
  finish(115);
  expect(back).not.toHaveBeenCalled();
});

test("sustained vertical motion also drops an already armed cue", () => {
  start();
  move(108, 201);
  expect(document.querySelector(".ios-edge-back[data-armed]")).toBeTruthy();
  move(109, 207);
  move(110, 214);
  expect(move(111, 223)).toBe(true);
  expect(document.querySelector(".ios-edge-back")).toBeNull();
  finish(118);
  expect(back).not.toHaveBeenCalled();
});

test("a dialog opening and closing between moves invalidates the drag", async () => {
  start();
  move(165);
  const account = document.body.appendChild(document.createElement("dialog"));
  account.open = true;
  await Promise.resolve();
  account.remove();
  expect(document.querySelector(".ios-edge-back")).toBeNull();
  finish();
  expect(back).not.toHaveBeenCalled();
});

test("another finger, a modal, rotation or teardown cancels the gesture", () => {
  start();
  move(165);
  fireEvent.touchStart(document.body, { touches: [point(165), point(21)] });
  finish();
  start();
  move(165);
  fireEvent.touchCancel(document.body);
  finish();
  start();
  move(165);
  window.dispatchEvent(new Event("resize"));
  finish();
  start();
  move(165);
  document.body.appendChild(document.createElement("dialog")).open = true;
  expect(move(170)).toBe(true);
  expect(document.querySelector(".ios-edge-back")).toBeNull();
  finish();
  start();
  move(165);
  life.abort();
  finish();
  expect(document.querySelector(".ios-edge-back")).toBeNull();
  expect(back).not.toHaveBeenCalled();
});

test("the list cue arms, disarms on reversal and cannot follow a new route", () => {
  const pane = document.createElement("main");
  pane.className = "channels-panes";
  pane.dataset.mobileRoute = "first";
  document.body.append(pane);
  root.dataset.iosBack = "list";
  start();
  move(90);
  const mark = document.querySelector(".ios-edge-back[data-list]");
  expect(mark?.hasAttribute("data-armed")).toBe(true);
  move(55);
  expect(mark?.isConnected).toBe(false);
  expect(move(90)).toBe(true);
  finish(90);
  expect(back).not.toHaveBeenCalled();
  start();
  move(90);
  pane.dataset.mobileRoute = "second";
  expect(move(170)).toBe(true);
  expect(document.querySelector(".ios-edge-back")).toBeNull();
  finish();
  expect(back).not.toHaveBeenCalled();
});
