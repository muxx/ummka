import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { SelectionReply } from "./SelectionReply.tsx";

function Pane({
  language = "en",
  thread,
  insert,
}: {
  language?: "en" | "ru";
  thread?: boolean;
  insert: (text: string) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  return (
    <section className={thread ? "thread-window" : "channels-conversation"}>
      <div
        className={thread ? "timeline-scroll thread-feed" : "timeline-scroll"}
        data-channel-id="c"
      >
        <article>
          <div data-quote-version="1">
            <strong>{thread ? "thread text" : "channel text"}</strong>
            <a href="#release">release plan</a>
            <pre>
              <code>short</code>
            </pre>
          </div>
        </article>
      </div>
      <SelectionReply
        field={field}
        language={language}
        channelId="c"
        inThread={Boolean(thread)}
        insert={insert}
      />
      <div className="draft-box">
        <textarea ref={field} />
      </div>
    </section>
  );
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(Range.prototype, "getClientRects");
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
});
function mockLayout(selectionRect?: () => DOMRect) {
  const rect = new DOMRect(10, 10, 250, 32);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(rect);
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
    rect,
  ] as unknown as DOMRectList);
  // jsdom provides DOM ranges without layout.
  Object.defineProperties(Range.prototype, {
    getClientRects: {
      configurable: true,
      value: () => [selectionRect?.() ?? rect],
    },
    getBoundingClientRect: { configurable: true, value: () => rect },
  });
}
test("keyboard and pointer selections target their own writable pane and reject an edited source", async () => {
  mockLayout();
  const channel = vi.fn(),
    thread = vi.fn();
  render(
    <>
      <Pane insert={channel} />
      <Pane thread language="ru" insert={thread} />
    </>,
  );
  const body = screen.getByText("thread text");
  const select = () => {
    const range = document.createRange();
    range.selectNodeContents(body);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  };
  fireEvent.keyDown(body, { key: "ArrowRight", shiftKey: true });
  select();
  const reply = screen.getByRole("button", {
    name: "Ответить — процитировать выделенное в треде",
  });
  expect(reply.textContent).toBe("Ответить");
  expect(
    screen.queryByRole("button", { name: "Reply with selection in channel" }),
  ).toBeNull();
  fireEvent.keyDown(body, { key: "Tab" });
  expect(document.activeElement).toBe(reply);
  fireEvent.click(reply);
  expect(thread).toHaveBeenCalledWith("> **thread text**\n\n");
  expect(channel).not.toHaveBeenCalled();
  screen.getAllByRole("textbox")[1].focus();
  fireEvent.pointerDown(body, {
    pointerType: "mouse",
    isPrimary: true,
    button: 0,
  });
  select();
  expect(reply.hidden).toBe(true);
  fireEvent.pointerUp(body, {
    pointerType: "mouse",
    isPrimary: true,
    button: 0,
  });
  expect(reply.hidden).toBe(false);
  body.parentElement?.setAttribute("data-quote-version", "2");
  await waitFor(() => expect(reply.hidden).toBe(true));
  fireEvent.click(reply);
  expect(thread).toHaveBeenCalledTimes(1);
  fireEvent.pointerDown(body, {
    pointerType: "touch",
    isPrimary: true,
    button: 0,
  });
  select();
  fireEvent.pointerUp(body, {
    pointerType: "touch",
    isPrimary: true,
    button: 0,
  });
  expect(reply.hidden).toBe(true);
});

test("hides Reply when horizontal code scrolling moves the selection out of its scrollport", () => {
  let left = 120;
  mockLayout(() => new DOMRect(left, 15, 20, 10));
  render(<Pane insert={vi.fn()} />);
  const code = screen.getByText("short");
  const pre = code.closest("pre");
  if (!pre) throw Error("Missing code scrollport");
  vi.spyOn(pre, "getBoundingClientRect").mockReturnValue(
    new DOMRect(100, 10, 100, 30),
  );
  const range = document.createRange();
  range.selectNodeContents(code);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  fireEvent.keyDown(code, { key: "ArrowRight", shiftKey: true });
  document.dispatchEvent(new Event("selectionchange"));
  const button = screen.getByRole("button", {
    name: "Reply with selection in channel",
  });
  left = 50;
  fireEvent.scroll(pre);
  expect(button.hidden).toBe(true);
});
test.each(["Escape", "Tab"])(
  "an open dialog receives %s immediately after a selection",
  (key) => {
    mockLayout();
    render(
      <>
        <Pane insert={vi.fn()} />
        <dialog>
          <button type="button">Save</button>
        </dialog>
      </>,
    );
    const body = screen.getByText("channel text");
    const range = document.createRange();
    range.selectNodeContents(body);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    fireEvent.keyDown(body, { key: "ArrowRight", shiftKey: true });
    document.dispatchEvent(new Event("selectionchange"));
    const reply = screen.getByRole("button", {
      name: "Reply with selection in channel",
    });
    const dialog = document.querySelector("dialog");
    if (!dialog) throw Error("Missing dialog");
    dialog.open = true;
    const save = screen.getByRole("button", { name: "Save" });
    save.focus();
    const handler = vi.fn();
    dialog.addEventListener("keydown", handler);
    expect(fireEvent.keyDown(save, { key })).toBe(true);
    expect(handler).toHaveBeenCalledOnce();
    expect(reply.hidden).toBe(true);
  },
);
test("tabbing backwards out of a mouse selection releases its keyboard shortcuts", () => {
  mockLayout();
  render(
    <>
      <button type="button">Before feed</button>
      <Pane insert={vi.fn()} />
    </>,
  );
  const body = screen.getByText("channel text");
  fireEvent.pointerDown(body, {
    pointerType: "mouse",
    isPrimary: true,
    button: 0,
  });
  const range = document.createRange();
  range.selectNodeContents(body);
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  fireEvent.pointerUp(body, {
    pointerType: "mouse",
    isPrimary: true,
    button: 0,
  });
  const reply = screen.getByRole("button", {
    name: "Reply with selection in channel",
  });
  expect(fireEvent.keyDown(body, { key: "Tab", shiftKey: true })).toBe(true);
  const before = screen.getByRole("button", { name: "Before feed" });
  before.focus();
  expect(reply.hidden).toBe(true);
  expect(fireEvent.keyDown(before, { key: "Tab" })).toBe(true);
  expect(fireEvent.keyDown(before, { key: "Escape" })).toBe(true);
  expect(document.activeElement).toBe(before);
});

test("cancels native text dragging only during a link-label selection", () => {
  mockLayout();
  render(<Pane insert={vi.fn()} />);
  const link = screen.getByRole("link", { name: "release plan" });
  const point = document.createRange();
  point.selectNodeContents(link);
  const original = Object.getOwnPropertyDescriptor(
    document,
    "caretRangeFromPoint",
  );
  Object.defineProperty(document, "caretRangeFromPoint", {
    configurable: true,
    value: () => point,
  });
  const mouse = { pointerType: "mouse", isPrimary: true, button: 0 };
  try {
    fireEvent.pointerDown(link, { ...mouse, clientX: 10, clientY: 10 });
    expect(fireEvent.dragStart(link)).toBe(true);
    fireEvent.pointerMove(link, {
      ...mouse,
      buttons: 1,
      clientX: 16,
      clientY: 10,
    });
    expect(fireEvent.dragStart(link)).toBe(false);
    fireEvent.pointerUp(link, mouse);
    expect(fireEvent.dragStart(link)).toBe(true);
    fireEvent.pointerDown(link, mouse);
    expect(fireEvent.click(link, { detail: 1 })).toBe(true);
  } finally {
    if (original)
      Object.defineProperty(document, "caretRangeFromPoint", original);
    else Reflect.deleteProperty(document, "caretRangeFromPoint");
  }
});
