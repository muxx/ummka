import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { observeIosEdgeBack } from "../controls/ios-edge-back.ts";
import { createTimelinePostTouch } from "./timeline-post-touch.ts";

const previousHitTest = Object.getOwnPropertyDescriptor(
  document,
  "elementFromPoint",
);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  if (previousHitTest)
    Object.defineProperty(document, "elementFromPoint", previousHitTest);
  else Reflect.deleteProperty(document, "elementFromPoint");
});

function touchSequence(target: HTMLElement, x: number, y: number) {
  const position = { bubbles: true, cancelable: true, clientX: x, clientY: y };
  for (const name of ["pointerdown", "pointerup"]) {
    fireEvent(
      target,
      Object.assign(new MouseEvent(name, position), {
        pointerType: "touch",
        pointerId: 1,
        isPrimary: true,
      }),
    );
  }
  fireEvent.click(target, { ...position, detail: 1 });
}

test("a near-edge touch uses the actual row even when Chromium targets its neighbor", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const open = vi.fn();
  render(
    <section {...createTimelinePostTouch()}>
      <article className="timeline-post">
        <button
          type="button"
          className="timeline-post-actions"
          onClick={() => open("first")}
        >
          First actions
        </button>
      </article>
      <article className="timeline-post">
        <button
          type="button"
          className="timeline-post-actions"
          onClick={() => open("next")}
        >
          Next actions
        </button>
        <a href="#reply">Published link</a>
      </article>
    </section>,
  );
  const first = screen.getByRole("button", { name: "First actions" });
  const next = screen.getByRole("button", { name: "Next actions" });
  const link = screen.getByRole("link", { name: "Published link" });
  link.addEventListener("click", (event) => {
    event.preventDefault();
    open("link");
  });
  const hit = vi.fn((_: number, y: number) => (y < 32 ? first : link));
  Object.defineProperty(document, "elementFromPoint", {
    value: hit,
    configurable: true,
  });

  // The event lands on Next, while its coordinates are still in First.
  touchSequence(next, 368, 31);
  expect(open.mock.calls).toEqual([["first"]]);
  expect(hit).toHaveBeenCalledWith(368, 31);

  touchSequence(link, 160, 40);
  expect(open.mock.calls).toEqual([["first"], ["link"]]);
  // Keyboard activation has no touch coordinates and still enters the real button.
  fireEvent.click(next, { detail: 0 });
  expect(open.mock.calls).toEqual([["first"], ["link"], ["next"]]);
});

test("channel body opens its thread, while a touch hold opens actions exactly once", () => {
  vi.useFakeTimers();
  try {
    const thread = vi.fn();
    const menu = vi.fn();
    render(
      <section {...createTimelinePostTouch(true)}>
        {/* biome-ignore lint/a11y/useKeyWithClickEvents: The fixture includes the keyboard thread button. */}
        <article
          className="timeline-post"
          data-body-opens-thread
          tabIndex={-1}
          onClick={(event) => {
            if (!event.detail && event.target === event.currentTarget) thread();
          }}
        >
          <p className="published-post">
            Body <a href="#target">Linked post</a>
          </p>
          <button
            type="button"
            className="timeline-open-thread"
            onClick={thread}
          >
            Thread
          </button>
          <button
            type="button"
            className="timeline-post-actions"
            onClick={menu}
          >
            More
          </button>
        </article>
      </section>,
    );
    const body = screen.getByText("Body");
    Object.defineProperty(document, "elementFromPoint", {
      value: () => body,
      configurable: true,
    });
    const link = screen.getByRole("link", { name: "Linked post" });
    fireEvent.click(link, { detail: 1 });
    expect(thread).not.toHaveBeenCalled();
    fireEvent.click(body, { detail: 1 });
    expect(thread).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(body);
    fireEvent.click(body, { detail: 2 });
    expect(thread).toHaveBeenCalledTimes(1);
    touchSequence(body, 10, 10);
    expect(thread).toHaveBeenCalledTimes(2);
    const pointer = (
      name: string,
      x: number,
      pointerType = "touch",
      target = body,
    ) =>
      fireEvent(
        target,
        Object.assign(
          new MouseEvent(name, { bubbles: true, clientX: x, clientY: 10 }),
          { pointerType, pointerId: 1, isPrimary: true },
        ),
      );
    const canSelect = () =>
      body.dispatchEvent(
        new Event("selectstart", { bubbles: true, cancelable: true }),
      );
    const life = new AbortController();
    const back = vi.fn();
    document.documentElement.dataset.iosBack = "";
    try {
      observeIosEdgeBack(window, life.signal);
      window.addEventListener("ummka-edge-back", back, { signal: life.signal });
      const touch = (clientX: number) => ({
        clientX,
        clientY: 10,
        identifier: 4,
      });
      pointer("pointerdown", 8);
      fireEvent.touchStart(body, { touches: [touch(8)] });
      pointer("pointermove", 15);
      fireEvent.touchMove(body, { touches: [touch(15)] });
      vi.advanceTimersByTime(250);
      expect(menu).not.toHaveBeenCalled();
      fireEvent.touchMove(body, { touches: [touch(130)] });
      pointer("pointerup", 130);
      fireEvent.touchEnd(body, { touches: [], changedTouches: [touch(130)] });
      expect(back).toHaveBeenCalledTimes(1);
      expect(canSelect()).toBe(true);
    } finally {
      life.abort();
      delete document.documentElement.dataset.iosBack;
    }
    pointer("pointerdown", 10);
    expect(canSelect()).toBe(false);
    vi.advanceTimersByTime(200);
    expect(menu).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(document.body, {
      pointerType: "mouse",
      pointerId: 8,
      isPrimary: true,
    });
    expect(canSelect()).toBe(false);
    fireEvent.pointerDown(document.body, {
      pointerType: "touch",
      isPrimary: false,
    });
    fireEvent.pointerUp(document.body, {
      pointerType: "touch",
      isPrimary: false,
    });
    fireEvent.touchEnd(document.body, { touches: [{ identifier: 1 }] });
    expect(canSelect()).toBe(false);
    pointer("pointerup", 10);
    expect(canSelect()).toBe(true);
    fireEvent.click(body, { detail: 1 });
    expect(thread).toHaveBeenCalledTimes(2);
    pointer("pointerdown", 10);
    pointer("pointermove", 22);
    vi.advanceTimersByTime(250);
    pointer("pointerup", 22);
    fireEvent.click(body, { detail: 1 });
    expect(menu).toHaveBeenCalledTimes(1);
    expect(thread).toHaveBeenCalledTimes(2);
    const row = body.closest("article");
    if (!row) throw Error("Message row missing");
    // Browsers still dispatch a click when a drag ends back in the gutter.
    pointer("pointerdown", 10, "mouse", row);
    expect(canSelect()).toBe(true);
    pointer("pointermove", 43, "mouse", row);
    pointer("pointerup", 10, "mouse", row);
    fireEvent.click(row, { detail: 1 });
    expect(thread).toHaveBeenCalledTimes(2);
    body.closest("article")?.removeAttribute("data-body-opens-thread");
    touchSequence(body, 10, 10);
    expect(thread).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Thread" }), {
      detail: 1,
    });
    expect(thread).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});
