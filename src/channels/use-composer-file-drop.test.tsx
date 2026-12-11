import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useComposerFileDrop } from "./use-composer-file-drop.ts";

const events = vi.hoisted(
  () => new Set<(event: { payload: object }) => void>(),
);
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("../build-platform.ts", () => ({ hasComposerFileDrop: true }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_: string, handler: (event: { payload: object }) => void) => {
    events.add(handler);
    return () => events.delete(handler);
  },
}));

function Box({
  name,
  enabled,
  accept,
}: {
  name: string;
  enabled: boolean;
  accept: (id: string) => void;
}) {
  const drop = useComposerFileDrop(enabled, accept);
  return (
    <div ref={drop.box} data-hover={drop.hovering}>
      <textarea aria-label={name} />
    </div>
  );
}

afterEach(() => {
  events.clear();
  Reflect.deleteProperty(document, "elementFromPoint");
});

test("only the topmost enabled composer receives the drop in window coordinates", () => {
  const channel = vi.fn(),
    thread = vi.fn();
  const ui = (enabled: boolean) => (
    <>
      <Box name="channel" enabled accept={channel} />
      <Box name="thread" enabled={enabled} accept={thread} />
      <button type="button">Overlay</button>
    </>
  );
  const view = render(ui(true));
  const field = screen.getByRole("textbox", { name: "thread" });
  const box = field.parentElement;
  if (!box) throw new Error("Missing reply composer");
  vi.spyOn(box, "getBoundingClientRect").mockReturnValue(
    new DOMRect(700, 220, 100, 100),
  );
  let hit: Element = field;
  const hitTest = vi.fn(() => hit);
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: hitTest,
  });
  const send = (payload: object) =>
    act(() => {
      for (const receive of events) receive({ payload });
    });
  send({ kind: "hover", x: 703, y: 242 });
  expect(hitTest).toHaveBeenCalledWith(703, 242);
  expect(field.parentElement?.dataset.hover).toBe("true");
  send({ kind: "leave" });
  expect(field.parentElement?.dataset.hover).toBe("false");
  send({ kind: "drop", x: 703, y: 242, token: "reply" });
  expect(thread).toHaveBeenCalledExactlyOnceWith("reply");
  expect(channel).not.toHaveBeenCalled();
  hit = field; // A popup can extend outside the bounds of its composer.
  send({ kind: "drop", x: 703, y: 180, token: "suggestion" });
  hit = screen.getByRole("button", { name: "Overlay" });
  send({ kind: "hover", x: 703, y: 242 });
  expect(box.dataset.hover).toBe("false");
  send({ kind: "drop", x: 703, y: 242, token: "covered" });
  expect(thread).toHaveBeenCalledTimes(1);
  expect(channel).not.toHaveBeenCalled();
  hit = document.body;
  send({ kind: "drop", x: 50, y: 20, token: "outside" });
  hit = field;
  view.rerender(ui(false));
  send({ kind: "drop", x: 703, y: 242, token: "blocked" });
  expect(thread).toHaveBeenCalledTimes(1);
  expect(channel).not.toHaveBeenCalled();
});
