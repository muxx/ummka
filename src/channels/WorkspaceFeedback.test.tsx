import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { measureFeedbackSafeArea } from "../controls/feedback-notice.test-utils.ts";
import "./workspace-dom.test-utils.ts";
import {
  reportSettingsError,
  useWorkspaceFeedback,
  WorkspaceFeedback,
  workspaceFeedbackDuration,
} from "./WorkspaceFeedback.tsx";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test.each(["matching", "unrelated"])(
  "a keyed announcement only clears a matching notice (%s error)",
  (error) => {
    const account = {};
    const { result } = renderHook(() => useWorkspaceFeedback(account, "team"));
    act(() => {
      result.current.report("The request was not confirmed.", {
        key: error === "matching" ? "thread" : "another thread",
        tone: "error",
      });
    });
    act(() => {
      result.current.report("Thread updated.", {
        key: "thread",
        tone: "success",
        announcementOnly: true,
      });
    });
    expect(result.current.announcement?.message).toBe("Thread updated.");
    if (error === "matching") expect(result.current.notice).toBeNull();
    else
      expect(result.current.notice?.message).toBe(
        "The request was not confirmed.",
      );
  },
);

function Workspace({
  account,
  suggest,
}: {
  account: object;
  suggest: boolean;
}) {
  const feedback = useWorkspaceFeedback(account, "team");
  return (
    <div className="channels-panes">
      {suggest && (
        <div
          className="draft-command-popup"
          role="listbox"
          aria-label="Suggestions"
        />
      )}
      <div className="draft-wrap" data-testid="draft" />
      <button
        type="button"
        onClick={() =>
          feedback.report("Couldn’t copy the link.", { tone: "error" })
        }
      >
        Copy link
      </button>
      <WorkspaceFeedback {...feedback} />
    </div>
  );
}

test("an announced workspace error gets its display interval after suggestions close", async () => {
  vi.useFakeTimers();
  const account = {};
  const viewport = document.documentElement;
  vi.spyOn(viewport, "clientHeight", "get").mockReturnValue(275);
  const { rerender } = render(<Workspace account={account} suggest />);
  const suggestions = screen.getByRole("listbox", { name: "Suggestions" });
  const draft = screen.getByTestId("draft");
  vi.spyOn(suggestions, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 65, 390, 141),
  );
  vi.spyOn(draft, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 206, 390, 69),
  );
  const copy = screen.getByRole("button", { name: "Copy link" });
  fireEvent.click(copy);
  measureFeedbackSafeArea(32);
  const error = screen.getByText("Couldn’t copy the link.");
  const notice = error.closest(".workspace-feedback");
  if (!notice) throw Error("Missing workspace error");
  vi.spyOn(notice, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 170, 31),
  );
  await act(async () => fireEvent.scroll(draft));
  expect(viewport.hasAttribute("data-feedback-obscured")).toBe(true);
  expect(error.closest('[role="status"]')).toBeTruthy();
  await act(async () => vi.advanceTimersByTime(workspaceFeedbackDuration + 1));
  expect(notice.getAttribute("data-shown")).toBe("true");
  expect(notice.hasAttribute("aria-hidden")).toBe(false);

  await act(async () =>
    rerender(<Workspace account={account} suggest={false} />),
  );
  expect(viewport.hasAttribute("data-feedback-obscured")).toBe(false);
  await act(async () => vi.advanceTimersByTime(workspaceFeedbackDuration - 1));
  expect(notice.getAttribute("data-shown")).toBe("true");
  await act(async () => vi.advanceTimersByTime(1));
  expect(notice.getAttribute("data-shown")).toBe("false");
});

test("an account success waits for a settings error to expire", () => {
  vi.useFakeTimers();
  const account = {};
  const { result } = renderHook(() => useWorkspaceFeedback(account, "team"));
  act(() => reportSettingsError(result.current.report, "en"));
  act(() => vi.advanceTimersByTime(1800));
  act(() =>
    result.current.report("Muted.", { scope: "account", tone: "success" }),
  );
  act(() => vi.advanceTimersByTime(799));
  expect(result.current.notice?.message).toBe("Couldn’t save settings.");
  act(() => vi.advanceTimersByTime(1));
  expect(result.current.notice?.message).toBe("Muted.");
  act(() => vi.advanceTimersByTime(workspaceFeedbackDuration));
  expect(result.current.notice?.shown).toBe(false);
});
