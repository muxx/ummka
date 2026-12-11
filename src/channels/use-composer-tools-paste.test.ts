import { act, renderHook } from "@testing-library/react";
import type { ClipboardEvent } from "react";
import { expect, test, vi } from "vitest";
import { readClipboardPaste } from "./read-clipboard-paste.ts";
import { useComposerTools } from "./use-composer-tools.ts";

vi.mock("../build-platform.ts", () => ({
  hasComposerImagePaste: true,
  targetPlatform: "linux",
}));
vi.mock("./read-clipboard-paste.ts", () => ({ readClipboardPaste: vi.fn() }));

test("an image that becomes ready after changing composer stays out of both drafts", async () => {
  const first = document.createElement("textarea");
  const second = document.createElement("textarea");
  document.body.append(first, second);
  try {
    first.focus();
    const field = { current: first };
    const { result } = renderHook(() =>
      useComposerTools({
        field,
        message: "",
        change: vi.fn(),
        emojiAccount: {
          readRecentEmoji: vi.fn(),
          rememberRecentEmoji: vi.fn(),
        },
        formattingKey: "post",
        online: true,
        disabled: false,
        readyFiles: false,
        linkLabel: "Link",
        submit: vi.fn(),
      }),
    );
    type ClipboardResult = Awaited<ReturnType<typeof readClipboardPaste>>;
    let deliver!: (data: ClipboardResult) => void;
    const pending = new Promise<ClipboardResult>((resolve) => {
      deliver = resolve;
    });
    vi.mocked(readClipboardPaste).mockReturnValueOnce(pending);
    const attach = vi.fn();
    result.current.paste(
      {
        currentTarget: first,
        nativeEvent: { isTrusted: true },
        clipboardData: { types: [] },
        preventDefault: vi.fn(),
      } as unknown as ClipboardEvent<HTMLTextAreaElement>,
      attach,
    );
    expect(readClipboardPaste).toHaveBeenCalledOnce();
    field.current = second;
    second.focus();
    await act(async () => {
      deliver({
        images: [new File(["png"], "image.png", { type: "image/png" })],
      });
      await pending;
    });
    expect(attach).not.toHaveBeenCalled();
  } finally {
    first.remove();
    second.remove();
  }
});
