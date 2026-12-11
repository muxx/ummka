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

test.each(["switch", "move caret"])(
  "settles a delayed image against the current composer and policy: %s",
  async (action) => {
    const first = document.createElement("textarea");
    const second = document.createElement("textarea");
    document.body.append(first, second);
    try {
      first.focus();
      const field = { current: first };
      const initialAttach = vi.fn();
      const latestAttach = vi.fn();
      const { result, rerender } = renderHook(
        ({ attach }) =>
          useComposerTools({
            field,
            attach,
            unreadable: vi.fn(),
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
        { initialProps: { attach: initialAttach } },
      );
      type ClipboardResult = Awaited<ReturnType<typeof readClipboardPaste>>;
      let deliver!: (data: ClipboardResult) => void;
      const pending = new Promise<ClipboardResult>((resolve) => {
        deliver = resolve;
      });
      vi.mocked(readClipboardPaste).mockReturnValueOnce(pending);
      act(() =>
        result.current.paste({
          currentTarget: first,
          nativeEvent: { isTrusted: true },
          clipboardData: { types: [] },
          preventDefault: vi.fn(),
        } as unknown as ClipboardEvent<HTMLTextAreaElement>),
      );
      expect(result.current.readingPaste).toBe(true);
      expect(readClipboardPaste).toHaveBeenCalledOnce();
      rerender({ attach: latestAttach });
      if (action === "switch") {
        field.current = second;
        second.focus();
      } else {
        first.value = "Still editing";
        first.setSelectionRange(2, 5);
      }
      await act(async () => {
        deliver({
          images: [new File(["png"], "image.png", { type: "image/png" })],
        });
        await pending;
      });
      expect(result.current.readingPaste).toBe(false);
      expect(initialAttach).not.toHaveBeenCalled();
      expect(latestAttach).toHaveBeenCalledTimes(action === "switch" ? 0 : 1);
      if (action === "move caret") {
        expect(first.value).toBe("Still editing");
        expect([first.selectionStart, first.selectionEnd]).toEqual([2, 5]);
      }
    } finally {
      first.remove();
      second.remove();
    }
  },
);
