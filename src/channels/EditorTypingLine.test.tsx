// @vitest-environment jsdom
import "./workspace-dom.test-utils.ts";
import { act, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { createEditorTyping } from "../mattermost/editor-typing.ts";
import { EditorTypingLine } from "./EditorTypingLine.tsx";

test("renewing a bot signal keeps a single activity beside human typing", () => {
  const listFormat = vi.spyOn(Intl, "ListFormat").mockImplementation(() => {
    throw new Error("ListFormat unavailable in this WebView");
  });
  const life = new AbortController();
  const state = createEditorTyping(life.signal);
  const channelId = "c".repeat(26);
  const person = (id: string) =>
    id.startsWith("bot")
      ? { name: "Сборщик", isBot: true }
      : { name: "Дарья", isBot: false };
  const entry = (userId: string) =>
    state.apply(
      { kind: "typing", channelId, rootId: null, userId, ageMs: 0 },
      "5000",
    );
  const view = render(
    <EditorTypingLine
      read={state.view}
      channelId={channelId}
      author={person}
      language="ru"
    />,
  );
  try {
    expect(screen.getByRole("status").hasAttribute("data-active")).toBe(false);
    act(() => {
      entry("bot");
      entry("human");
      entry("bot");
    });
    expect(screen.getByRole("status").hasAttribute("data-active")).toBe(true);
    expect(screen.getAllByText("работает…")).toHaveLength(1);
    expect(screen.getAllByText("печатает…")).toHaveLength(1);
    act(() =>
      state.apply(
        {
          kind: "posts",
          changes: [
            {
              kind: "created",
              channelId,
              rootId: null,
              postId: "post",
              authorId: "bot",
              audience: { mentioned: false, following: false },
              notification: {},
            },
          ],
        },
        "5000",
      ),
    );
    expect(screen.queryByText("работает…")).toBeNull();
    expect(screen.getByText("печатает…")).toBeTruthy();
    const width = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(224);
    const intrinsic = vi
      .spyOn(HTMLElement.prototype, "scrollWidth", "get")
      .mockReturnValue(260);
    try {
      view.unmount();
      act(() => {
        entry("bot");
        entry("bot2");
        entry("human2");
      });
      const narrow = render(
        <EditorTypingLine
          read={state.view}
          channelId={channelId}
          author={person}
          language="ru"
        />,
      );
      expect(screen.getByRole("status").lastElementChild?.textContent).toBe(
        "Печатают: 2… · Работают: 2…",
      );
      expect(
        screen
          .getByRole("status")
          .querySelector('[aria-hidden="true"] [data-tooltip]'),
      ).toBeNull();
      for (const authorId of ["human", "human2"]) {
        act(() =>
          state.apply(
            {
              kind: "posts",
              changes: [
                {
                  kind: "created",
                  channelId,
                  rootId: null,
                  postId: `reply-${authorId}`,
                  authorId,
                  audience: { mentioned: false, following: false },
                  notification: {},
                },
              ],
            },
            "5000",
          ),
        );
      }
      expect(screen.getByRole("status").lastElementChild?.textContent).toBe(
        "Работают: 2…",
      );
      act(() => {
        for (const authorId of ["bot", "bot2"]) {
          state.apply(
            {
              kind: "posts",
              changes: [
                {
                  kind: "created",
                  channelId,
                  rootId: null,
                  postId: `reply-${authorId}`,
                  authorId,
                  audience: { mentioned: false, following: false },
                  notification: {},
                },
              ],
            },
            "5000",
          );
        }
      });
      expect(screen.getByRole("status").hasAttribute("data-active")).toBe(
        false,
      );
      expect(screen.getByRole("status").textContent).toBe("");
      narrow.unmount();
    } finally {
      intrinsic.mockRestore();
      width.mockRestore();
    }
  } finally {
    view.unmount();
    life.abort();
    listFormat.mockRestore();
  }
});
