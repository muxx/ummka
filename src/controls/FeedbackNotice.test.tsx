import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import "../channels/workspace-dom.test-utils.ts";
import { readFileSync } from "node:fs";
import { FeedbackNotice } from "./FeedbackNotice";
import { measureFeedbackSafeArea } from "./feedback-notice.test-utils.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

test("entry link feedback leaves visible sign-in controls and navigation clear", async () => {
  const viewport = document.documentElement;
  vi.spyOn(viewport, "clientHeight", "get").mockReturnValue(400);
  const { unmount } = render(
    <>
      <header className="entry-bar" data-testid="entry-bar">
        <button type="button">Back</button>
      </header>
      <div className="entry-card" data-testid="sign-in-card">
        <button type="button">Sign in</button>
      </div>
      <FeedbackNotice
        label="Message link"
        actions={<button type="button">Try again</button>}
      >
        The linked message is waiting.
      </FeedbackNotice>
    </>,
  );
  measureFeedbackSafeArea();
  const bar = screen.getByTestId("entry-bar");
  vi.spyOn(bar, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 400, 44),
  );
  const card = screen.getByTestId("sign-in-card");
  vi.spyOn(card, "getBoundingClientRect").mockReturnValue(
    new DOMRect(8, 58, 280, 318),
  );
  const retry = screen.getByRole("button", { name: "Try again" });
  const notice = screen.getByRole("complementary", { name: "Message link" });
  Object.defineProperty(notice, "scrollHeight", { value: 44 });
  const signIn = screen.getByRole("button", { name: "Sign in" });
  vi.spyOn(signIn, "getBoundingClientRect").mockReturnValue(
    new DOMRect(8, 152, 280, 52),
  );
  signIn.focus();
  fireEvent.scroll(card);
  await waitFor(() =>
    expect(viewport.style.getPropertyValue("--feedback-inset")).toBe("16px"),
  );
  expect(document.activeElement).toBe(signIn);
  expect(viewport.style.getPropertyValue("--feedback-top")).toBe("212px");
  expect(viewport.style.getPropertyValue("--feedback-bar-bottom")).toBe("44px");
  expect(retry).toBeTruthy();
  expect(viewport.hasAttribute("data-actionable-feedback")).toBe(false);
  unmount();
  expect(viewport.style.getPropertyValue("--feedback-inset")).toBe("");
});

test("the latest brief notice gets the shared gap above the composer", () => {
  const viewport = document.documentElement;
  vi.spyOn(viewport, "clientHeight", "get").mockReturnValue(400);
  render(
    <div className="channels-panes">
      <div className="draft-wrap" data-testid="draft" />
      <FeedbackNotice role="status">Message saved.</FeedbackNotice>
      <FeedbackNotice role="status">Message link copied.</FeedbackNotice>
    </div>,
  );
  measureFeedbackSafeArea();
  const draft = screen.getByTestId("draft");
  vi.spyOn(draft, "getBoundingClientRect").mockReturnValue(
    new DOMRect(8, 310, 280, 90),
  );
  fireEvent.scroll(draft);
  expect(viewport.style.getPropertyValue("--feedback-inset")).toBe("98px");
  expect(
    screen
      .getByText("Message link copied.")
      .hasAttribute("data-feedback-covered"),
  ).toBe(false);
  expect(
    screen.getByText("Message saved.").hasAttribute("data-feedback-covered"),
  ).toBe(true);
});

test("a brief notice that updates its text takes priority over an older result", async () => {
  const notices = (text: string) => (
    <>
      <FeedbackNotice>{text}</FeedbackNotice>
      <FeedbackNotice>Message link copied.</FeedbackNotice>
    </>
  );
  const { rerender } = render(notices("This is the first result."));
  const result = screen.getByText("This is the first result.");
  expect(result.hasAttribute("data-feedback-covered")).toBe(true);
  rerender(notices("This is the last result."));
  expect(screen.getByText("This is the last result.")).toBe(result);
  await waitFor(() =>
    expect(result.hasAttribute("data-feedback-covered")).toBe(false),
  );
  expect(
    screen
      .getByText("Message link copied.")
      .hasAttribute("data-feedback-covered"),
  ).toBe(true);
});

test("placement passes the full touch target size to the safe-area layout", () => {
  const viewport = document.documentElement;
  vi.spyOn(viewport, "clientHeight", "get").mockReturnValue(275);
  render(
    <>
      <div className="entry-card">
        <button type="button">Sign in</button>
      </div>
      <FeedbackNotice
        label="Message link"
        actions={<button type="button">Retry</button>}
      >
        Couldn’t read this link.
      </FeedbackNotice>
    </>,
  );
  measureFeedbackSafeArea();
  const signIn = screen.getByRole("button", { name: "Sign in" });
  vi.spyOn(signIn, "getBoundingClientRect").mockReturnValue(
    new DOMRect(8, 100, 374, 175),
  );
  const notice = screen.getByRole("complementary", { name: "Message link" });
  const retry = screen.getByRole("button", { name: "Retry" });
  Object.defineProperty(notice, "scrollHeight", { value: 80 });
  Object.defineProperty(retry, "offsetHeight", { value: 44 });
  fireEvent.scroll(signIn);
  expect(viewport.style.getPropertyValue("--feedback-action-target")).toBe(
    "44px",
  );
  expect(viewport.style.getPropertyValue("--feedback-inset")).toBe("183px");
});

test("placement keeps the suggestion available with or without room for the action", async () => {
  const viewport = document.documentElement;
  vi.spyOn(viewport, "clientHeight", "get").mockReturnValue(275);
  render(
    <div className="channels-panes">
      <div
        className="draft-command-popup"
        role="listbox"
        aria-label="Suggestions"
      />
      <FeedbackNotice
        label="Message link"
        actions={<button type="button">Retry</button>}
      >
        Couldn’t read this link.
      </FeedbackNotice>
      <FeedbackNotice role="status">Couldn’t copy the link.</FeedbackNotice>
    </div>,
  );
  measureFeedbackSafeArea(32);
  const suggestions = screen.getByRole("listbox", { name: "Suggestions" });
  const suggestionBounds = vi
    .spyOn(suggestions, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 65, 390, 141));
  const notice = screen.getByRole("complementary", { name: "Message link" });
  const retry = screen.getByRole("button", { name: "Retry" });
  const brief = screen.getByText("Couldn’t copy the link.");
  vi.spyOn(brief, "getBoundingClientRect").mockImplementation(() =>
    viewport.hasAttribute("data-paired-feedback")
      ? new DOMRect(0, 0, 140, 52)
      : new DOMRect(0, 0, 170, 31),
  );
  Object.defineProperty(notice, "scrollHeight", { value: 120 });
  Object.defineProperty(retry, "offsetHeight", { value: 44 });
  fireEvent.scroll(suggestions);
  expect(viewport.style.getPropertyValue("--feedback-inset")).toBe("16px");
  expect(viewport.style.getPropertyValue("--feedback-top")).toBe("214px");
  expect(viewport.hasAttribute("data-feedback-obscured")).toBe(true);
  expect(viewport.hasAttribute("data-feedback-action-deferred")).toBe(false);

  const draft = document.createElement("div");
  draft.className = "draft-wrap";
  vi.spyOn(draft, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 206, 390, 69),
  );
  suggestions.after(draft);
  await waitFor(() =>
    expect(viewport.hasAttribute("data-feedback-action-deferred")).toBe(true),
  );
  expect(viewport.hasAttribute("data-feedback-obscured")).toBe(true);

  suggestionBounds.mockReturnValue(new DOMRect(0, 78, 390, 128));
  fireEvent.scroll(suggestions);
  expect(viewport.hasAttribute("data-feedback-action-deferred")).toBe(true);
  expect(viewport.hasAttribute("data-feedback-obscured")).toBe(false);

  suggestions.remove();
  await waitFor(() =>
    expect(viewport.hasAttribute("data-feedback-action-deferred")).toBe(false),
  );
  expect(viewport.hasAttribute("data-feedback-obscured")).toBe(false);
});

test("a later confirmation leaves an error visible until its timer expires", async () => {
  const notices = (shown: boolean) => (
    <>
      <FeedbackNotice tone="error" shown={shown} role="status">
        Couldn’t copy the link.
      </FeedbackNotice>
      <FeedbackNotice role="status">This is the last result.</FeedbackNotice>
    </>
  );
  const { rerender } = render(notices(true));
  const error = screen.getByText("Couldn’t copy the link.");
  const result = screen.getByText("This is the last result.");
  expect(error.hasAttribute("data-feedback-covered")).toBe(false);
  expect(result.hasAttribute("data-feedback-covered")).toBe(true);
  expect(result.hasAttribute("aria-hidden")).toBe(false);
  rerender(notices(false));
  await waitFor(() =>
    expect(result.hasAttribute("data-feedback-covered")).toBe(false),
  );
});

test("an older result stays retired after a newer confirmation expires", async () => {
  const notices = (shown: boolean, text = "This is the last result.") => (
    <>
      <FeedbackNotice>{text}</FeedbackNotice>
      <FeedbackNotice shown={shown}>Message link copied.</FeedbackNotice>
    </>
  );
  const { rerender } = render(notices(true));
  const boundary = screen.getByText("This is the last result.");
  expect(boundary.hasAttribute("data-feedback-covered")).toBe(true);
  rerender(notices(false));
  await waitFor(() =>
    expect(
      screen.getByText("Message link copied.").getAttribute("aria-hidden"),
    ).toBe("true"),
  );
  expect(boundary.hasAttribute("data-feedback-covered")).toBe(true);

  rerender(notices(false, "This is the first result."));
  expect(screen.getByText("This is the first result.")).toBe(boundary);
  await waitFor(() =>
    expect(boundary.hasAttribute("data-feedback-covered")).toBe(false),
  );
});

test("a dialog error does not enter workspace notice placement", () => {
  const dialog = (shown: boolean) => (
    <dialog open>
      <style>{readFileSync("src/controls/feedback-notice.css", "utf8")}</style>
      <FeedbackNotice inDialog role="alert" tone="error" shown={shown}>
        Failed
      </FeedbackNotice>
    </dialog>
  );
  const { rerender } = render(dialog(true));
  const notice = screen.getByRole("alert");
  expect(notice.classList.contains("dialog-feedback")).toBe(true);
  expect(notice.classList.contains("workspace-feedback")).toBe(false);
  expect(notice.getAttribute("data-feedback-error")).toBe("true");
  expect(getComputedStyle(notice).opacity).toBe("1");
  rerender(dialog(false));
  expect(screen.getByText("Failed")).toBe(notice);
  expect(notice.getAttribute("aria-hidden")).toBe("true");
  expect(getComputedStyle(notice).opacity).toBe("0");
});

test("an error follows the visible gap when the keyboard pans", () => {
  const visual = new EventTarget();
  vi.stubGlobal("visualViewport", visual);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const root = document.documentElement;
  vi.spyOn(root, "clientHeight", "get").mockReturnValue(844);
  root.style.overflowY = "hidden";
  onTestFinished(() => {
    root.style.removeProperty("overflow-y");
  });
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 750, 188),
  );
  render(
    <div className="channels-panes">
      <div className="draft-wrap">
        <textarea aria-label="Message" />
      </div>
      <FeedbackNotice tone="error" role="alert">
        Could not confirm the mark.
      </FeedbackNotice>
    </div>,
  );
  const editor = screen.getByRole("textbox");
  editor.focus();
  const safe = document.querySelector(".feedback-safe-area");
  const draft = editor.parentElement;
  if (!safe || !draft) throw Error("Missing editor or safe area");
  let top = 0;
  vi.spyOn(safe, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, top + 8, 750, 164),
  );
  vi.spyOn(draft, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, top + 90, 750, 98),
  );
  visual.dispatchEvent(new Event("resize"));
  expect(root.style.getPropertyValue("--feedback-inset")).toBe("762px");
  top = 60;
  visual.dispatchEvent(new Event("scroll"));
  expect(root.style.getPropertyValue("--feedback-inset")).toBe("702px");
  expect(document.activeElement).toBe(editor);
});
