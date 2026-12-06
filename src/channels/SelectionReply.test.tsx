import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { SelectionReply } from "./SelectionReply.tsx";

function Pane({
  thread,
  insert,
}: {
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
          </div>
        </article>
      </div>
      <SelectionReply
        field={field}
        language="en"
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
  vi.restoreAllMocks();
  Reflect.deleteProperty(Range.prototype, "getClientRects");
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
});
test("keyboard and pointer selections target their own writable pane and reject an edited source", async () => {
  const rect = new DOMRect(10, 10, 250, 32);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(rect);
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
    rect,
  ] as unknown as DOMRectList);
  // jsdom provides DOM ranges without layout.
  Object.defineProperties(Range.prototype, {
    getClientRects: { configurable: true, value: () => [rect] },
    getBoundingClientRect: { configurable: true, value: () => rect },
  });
  const channel = vi.fn(),
    thread = vi.fn();
  render(
    <>
      <Pane insert={channel} />
      <Pane thread insert={thread} />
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
    name: "Reply with selection in thread",
  });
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
