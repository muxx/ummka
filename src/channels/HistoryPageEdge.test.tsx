import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HistoryPageEdge } from "./HistoryPageEdge.tsx";
import { PaneVisible } from "./pane-visible.ts";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const wait = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });
const loading = "Loading messages…";
test.each(["up", "down", "older", "newer", "gap"] as const)(
  "only an uninterrupted visible read shows progress at %s",
  (direction) => {
    const run = vi.fn();
    const view = (request?: object, visible = true, failed = false) => (
      <PaneVisible value={visible}>
        <HistoryPageEdge
          direction={direction}
          locale="en"
          request={request}
          description={failed ? "Offline" : "Gap"}
          failed={failed}
          action={{ label: "Continue", run }}
        />
      </PaneVisible>
    );
    const first = {},
      second = {};
    const { rerender } = render(view(first));
    const status = screen.getByRole("status");
    expect(status.closest("[data-loading]")).toBeTruthy();
    wait(600);
    rerender(view(second));
    wait(999);
    expect(screen.getByRole("status").textContent).toBe("Gap");
    fireEvent.click(screen.getByRole("button"));
    expect(run).not.toHaveBeenCalled();
    rerender(view(second, false));
    wait(1000);
    expect(screen.queryByText(loading)).toBeNull();
    rerender(view(second));
    wait(999);
    expect(screen.queryByText(loading)).toBeNull();
    rerender(view(second));
    wait(1);
    expect(screen.getByRole("status").textContent).toBe(loading);
    expect(screen.getByRole("status")).toBe(status);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(view());
    expect(screen.queryByText(loading)).toBeNull();
    rerender(view(first));
    wait(400);
    rerender(view(undefined, true, true));
    wait(1000);
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("Offline");
    fireEvent.click(screen.getByRole("button", { name: "Offline Try again" }));
    expect(run).toHaveBeenCalledOnce();
    rerender(view(second));
    expect(screen.getByRole("status").textContent).toBe(loading);
  },
);

test("a provisional link gap waits for progress and releases its action immediately on failure", () => {
  const view = (request?: object, failed = false) => (
    <HistoryPageEdge
      direction="up"
      locale="en"
      deferPending
      request={request}
      description={failed ? "Offline" : "Gap"}
      failed={failed}
      action={{ label: "Continue", run: vi.fn() }}
    />
  );
  const { rerender } = render(view({}));
  wait(999);
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  wait(1);
  expect(screen.getByRole("status").textContent).toBe(loading);
  rerender(view({}));
  expect(screen.queryByRole("status")).toBeNull();
  rerender(view(undefined, true));
  expect(
    screen.getByRole("button", { name: "Offline Try again" }),
  ).toBeTruthy();
});
