import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  readGifPage,
  readGifPreview,
  readGifsById,
} from "../mattermost/giphy.ts";
import type { GifPickerPolicy } from "../mattermost/workspace-preferences.ts";
import { ComposerGifPicker } from "./ComposerGifPicker.tsx";
import { ComposerToolButtons } from "./ComposerTools.tsx";
import { useComposerTools } from "./use-composer-tools.ts";
import "./workspace-dom.test-utils.ts";

vi.mock("../mattermost/giphy.ts", async (original) => ({
  // The pure link parser stays real; host reads are mocked.
  ...(await original<typeof import("../mattermost/giphy.ts")>()),
  readGifPage: vi.fn(),
  readGifPreview: vi.fn(),
  readGifsById: vi.fn(),
}));

const emojiAccount = {
  readRecentEmoji: vi.fn(),
  rememberRecentEmoji: vi.fn(),
  readGifFavorites: vi.fn(async () => ["a"]),
  addGifFavorite: vi.fn(async () => {}),
  removeGifFavorite: vi.fn(async () => {}),
};

function Composer({
  initial,
  gifPicker,
  disabled = false,
}: {
  initial: string;
  gifPicker?: GifPickerPolicy;
  disabled?: boolean;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [message, setMessage] = useState(initial);
  const tools = useComposerTools({
    field,
    attach: vi.fn(),
    unreadable: vi.fn(),
    message,
    change: (next) => {
      setMessage(next);
      return true;
    },
    emojiAccount,
    gifPicker,
    formattingKey: "post",
    online: true,
    disabled,
    readyFiles: false,
    linkLabel: "Link",
    submit: vi.fn(),
  });
  return (
    <>
      <textarea
        aria-label="Message"
        ref={field}
        value={message}
        onChange={(event) => setMessage(event.currentTarget.value)}
      />
      <ComposerToolButtons language="en" tools={tools} disabled={disabled} />
      {tools.gif && (
        <ComposerGifPicker
          gifKey={tools.gif.key}
          account={emojiAccount}
          anchor={tools.gif.anchor}
          keyboard={tools.gif.keyboard}
          language="en"
          online
          close={tools.closeGif}
        />
      )}
    </>
  );
}

const wave = {
  id: "a",
  title: "Wave",
  url: "https://media.giphy.com/media/a/200.gif",
  preview: {
    url: "https://media.giphy.com/media/a/200w.gif",
    width: 200,
    height: 100,
  },
};

beforeEach(() => {
  vi.mocked(readGifPage).mockResolvedValue({
    results: [wave],
    nextOffset: null,
  });
  vi.mocked(readGifsById).mockResolvedValue([wave]);
  vi.mocked(readGifPreview).mockReturnValue(new Promise(() => {}));
});
afterEach(cleanup);

test("the GIF button appears beside emoji only with the server policy", () => {
  const view = render(<Composer initial="" />);
  screen.getByRole("button", { name: "Insert emoji" });
  expect(screen.queryByRole("button", { name: "Insert GIF" })).toBeNull();
  view.rerender(<Composer initial="" gifPicker={{ key: "key" }} />);
  const button = screen.getByRole("button", { name: "Insert GIF" });
  expect(button.previousElementSibling?.getAttribute("aria-label")).toBe(
    "Insert emoji",
  );
  expect(button.getAttribute("aria-haspopup")).toBe("dialog");
  view.rerender(<Composer initial="" gifPicker={{ key: "key" }} disabled />);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Insert GIF" })
      .disabled,
  ).toBe(true);
});

test("a chosen GIF replaces the saved selection with spaces and keeps the caret after it", async () => {
  render(<Composer initial="hello world" gifPicker={{ key: "key" }} />);
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Message",
  });
  // jsdom has no layout. Insertion requires a field that is still rendered.
  field.getClientRects = () => [new DOMRect()] as unknown as DOMRectList;
  field.focus();
  field.setSelectionRange(5, 11);
  const button = screen.getByRole("button", { name: "Insert GIF" });
  fireEvent.click(button, { detail: 1 });
  expect(button.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(await screen.findByRole("button", { name: "Wave" }));
  const markdown = "![Wave](https://media.giphy.com/media/a/200.gif)";
  expect(field.value).toBe(`hello ${markdown} `);
  expect(document.activeElement).toBe(field);
  expect(field.selectionStart).toBe(`hello ${markdown} `.length);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(emojiAccount.rememberRecentEmoji).not.toHaveBeenCalled();
});

test("dismissing the GIF picker returns focus to its button and leaves the text", async () => {
  render(<Composer initial="draft" gifPicker={{ key: "key" }} />);
  const button = screen.getByRole("button", { name: "Insert GIF" });
  fireEvent.click(button, { detail: 0 });
  await screen.findByRole("button", { name: "Wave" });
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(button);
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value,
  ).toBe("draft");
});

test("removing the server policy closes an open GIF picker", async () => {
  const view = render(<Composer initial="" gifPicker={{ key: "key" }} />);
  fireEvent.click(screen.getByRole("button", { name: "Insert GIF" }));
  await screen.findByRole("dialog", { name: "Insert GIF" });
  view.rerender(<Composer initial="" />);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "Insert GIF" })).toBeNull();
});

test("a favorite inserts the same Markdown as a search result", async () => {
  render(<Composer initial="hi" gifPicker={{ key: "key" }} />);
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Message",
  });
  field.getClientRects = () => [new DOMRect()] as unknown as DOMRectList;
  field.focus();
  field.setSelectionRange(2, 2);
  fireEvent.click(screen.getByRole("button", { name: "Insert GIF" }));
  fireEvent.click(await screen.findByRole("tab", { name: "Favorites" }));
  const favorite = await within(
    await screen.findByRole("tabpanel", { name: "Favorites" }),
  ).findByRole("button", { name: "Wave" });
  expect(readGifsById).toHaveBeenCalledWith(
    "key",
    ["a"],
    expect.any(AbortSignal),
  );
  fireEvent.click(favorite);
  expect(field.value).toBe(
    "hi ![Wave](https://media.giphy.com/media/a/200.gif) ",
  );
  expect(emojiAccount.rememberRecentEmoji).not.toHaveBeenCalled();
});
