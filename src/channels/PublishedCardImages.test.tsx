import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { IntegrationCard } from "../mattermost/integration-cards.ts";
import { ChannelTimeline } from "./ChannelTimeline.tsx";
import { CardImageConnection } from "./PublishedCardImages.tsx";
import { PublishedPostCards } from "./PublishedPostBody.tsx";

const observers = new Set<(visible: boolean) => void>();
const painted = vi.fn();
const channelId = "c".repeat(26);
const id = "p".repeat(26);
const post = { channelId, id, updateAt: 400 };
const picture = (title: string): IntegrationCard => ({
  title,
  image: { url: `https://example.invalid/${title}.png` },
  fields: [],
});
const sample = (red: number) => ({
  sourceWidth: 24,
  sourceHeight: 48,
  format: "image/png" as const,
  width: 1,
  height: 1,
  pixels: new Uint8ClampedArray([red, 0, 0, 128]),
});

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private readonly publish: (visible: boolean) => void;
      constructor(callback: IntersectionObserverCallback) {
        this.publish = (isIntersecting) =>
          callback(
            [{ isIntersecting } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
      }
      observe() {
        observers.add(this.publish);
      }
      disconnect() {
        observers.delete(this.publish);
      }
    },
  );
  vi.stubGlobal(
    "ImageData",
    class {
      constructor(readonly data: Uint8ClampedArray) {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    putImageData: painted,
  } as unknown as CanvasRenderingContext2D);
});
afterEach(() => {
  observers.clear();
  painted.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function show(visible: boolean) {
  act(() => {
    for (const observe of observers) observe(visible);
  });
}

type Connection = NonNullable<
  ComponentProps<typeof CardImageConnection>["value"]
>["connection"];

function view(connection: Connection, cards: IntegrationCard[]) {
  return (
    <CardImageConnection value={{ connection, modal() {} }}>
      <PublishedPostCards
        cards={cards}
        post={post}
        locale="en"
        authorName="Build"
      />
    </CardImageConnection>
  );
}

test("removing an image above the live viewport does not pull the reader off the end", async () => {
  let remove!: (value: null) => void;
  const delayed = new Promise<null>((resolve) => {
    remove = resolve;
  });
  const readFrame = vi.fn().mockReturnValue(delayed);
  const connection = {
    openCardImageView: vi.fn().mockResolvedValue({ readFrame, close: vi.fn() }),
  };
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.matches(".published-card-image"))
        return new DOMRect(0, -340, 640, 320);
      if (this.matches("article")) return new DOMRect(0, -400, 640, 450);
      return new DOMRect(0, 0, 680, 400);
    },
  );
  const { container } = render(
    <CardImageConnection value={{ connection, modal() {} }}>
      <ChannelTimeline
        channelId={channelId}
        page={{
          posts: [
            {
              ...post,
              userId: "author",
              createAt: 400,
              editAt: 0,
              type: "",
              rootId: null,
              message: "Earlier integration",
              messageSource: null,
              hashtags: "",
              isPinned: false,
              cards: [{ ...picture("Report"), footer: "Visible footer" }],
            },
          ],
          older: { kind: "end" },
          newer: { kind: "end" },
          firstInaccessiblePostTime: 0,
        }}
        locale="en"
        timeZone="UTC"
        offline={false}
        author={() => ({ name: "Build" })}
      />
    </CardImageConnection>,
  );
  const pane = screen.getByRole("region", { name: "Channel messages" });
  const placeholder = () => container.querySelector(".published-card-image");
  const height = () => (placeholder() ? 1500 : 1172);
  let scroll = 1100;
  Object.defineProperties(pane, {
    clientHeight: { value: 400 },
    scrollHeight: { get: height },
    scrollTop: {
      get: () => (scroll = Math.min(scroll, height() - 400)),
      set: (value: number) => {
        scroll = Math.max(0, Math.min(value, height() - 400));
      },
    },
  });
  fireEvent.scroll(pane);
  show(true);
  await waitFor(() => expect(readFrame).toHaveBeenCalledTimes(1));
  expect(pane.scrollTop).toBe(1100);
  await act(async () => remove(null));
  expect(placeholder()).toBeNull();
  expect(pane.scrollTop).toBe(772);
});

test("only visible cards open a view, and a reordered snapshot rejects old pixels at the same post version", async () => {
  let deliver!: (frame: ReturnType<typeof sample>) => void;
  const delayed = new Promise<ReturnType<typeof sample>>((resolve) => {
    deliver = resolve;
  });
  const oldRead = vi.fn().mockReturnValue(delayed);
  const currentRead = vi.fn().mockResolvedValue(sample(32));
  const close = vi.fn();
  const connect = vi
    .fn()
    .mockResolvedValueOnce({ readFrame: oldRead, close })
    .mockResolvedValueOnce({ readFrame: currentRead, close });
  const art = picture("Result");
  const other = { title: "Text only", fields: [] };
  const connection = { openCardImageView: connect };
  const result = render(view(connection, [other]));
  show(true);
  expect(connect).not.toHaveBeenCalled();
  result.rerender(view(connection, [art, other]));
  expect(connect).not.toHaveBeenCalled();
  show(true);
  await waitFor(() => expect(oldRead).toHaveBeenCalledTimes(1));

  result.rerender(view(connection, [other, art]));
  await screen.findByRole("button", { name: "Open image: Result" });
  expect(connect).toHaveBeenCalledTimes(2);
  expect(connect.mock.calls[0][1].aborted).toBe(true);
  expect(currentRead.mock.calls[0][0]).toMatchObject({
    card: 1,
    role: "image",
    updateAt: post.updateAt,
  });
  await act(async () => {
    deliver(sample(255));
  });
  expect(painted).toHaveBeenCalledTimes(1);
  expect(painted.mock.calls[0][0].data[0]).toBe(32);

  show(false);
  await waitFor(() =>
    expect(result.container.querySelector("canvas")?.width).toBe(0),
  );
  expect(connect.mock.calls[1][1].aborted).toBe(true);
  expect(
    screen.queryByRole("button", { name: "Open image: Result" }),
  ).toBeNull();
});

test("retry confirms only the failed role and retains the adjacent image", async () => {
  const initial = vi.fn(async ({ card }) => {
    if (card === 0) throw { kind: "unexpectedStatus", status: 503 };
    return sample(101);
  });
  const retry = vi.fn().mockResolvedValue(sample(38));
  const close = vi.fn().mockResolvedValue(undefined);
  const connect = vi
    .fn()
    .mockResolvedValueOnce({ readFrame: initial, close })
    .mockResolvedValueOnce({ readFrame: retry, close });
  const cards = [picture("First"), picture("Second")];
  render(view({ openCardImageView: connect }, cards));
  show(true);
  const control = await screen.findByRole("button", { name: "Retry" });
  await screen.findByRole("button", { name: "Open image: Second" });
  fireEvent.click(control);
  await screen.findByRole("button", { name: "Open image: First" });
  expect(initial).toHaveBeenCalledTimes(2);
  expect(retry).toHaveBeenCalledTimes(1);
  expect(retry.mock.calls[0][0]).toMatchObject({ card: 0, role: "image" });
  expect(close).toHaveBeenCalledTimes(1);
  expect(painted.mock.calls.map(([image]) => image.data[0])).toEqual([101, 38]);
});

test("returning to a visible post starts a fresh observation after a successful retry", async () => {
  const failed = vi
    .fn()
    .mockRejectedValue({ kind: "unexpectedStatus", status: 503 });
  const retry = vi.fn().mockResolvedValue(sample(38));
  const reopened = vi.fn().mockResolvedValue(sample(60));
  const close = vi.fn().mockResolvedValue(undefined);
  const connect = vi
    .fn()
    .mockResolvedValueOnce({ readFrame: failed, close })
    .mockResolvedValueOnce({ readFrame: retry, close })
    .mockResolvedValueOnce({ readFrame: reopened, close });
  const result = render(
    view({ openCardImageView: connect }, [picture("Result")]),
  );
  show(true);
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  const button = await screen.findByRole("button", {
    name: "Open image: Result",
  });
  const canvas = result.container.querySelector("canvas");
  expect(canvas?.width).toBe(1);

  show(false);
  await waitFor(() => expect(canvas?.width).toBe(0));
  expect(connect.mock.calls[0][1].aborted).toBe(true);
  show(true);
  expect(
    await screen.findByRole("button", { name: "Open image: Result" }),
  ).toBe(button);
  expect(connect).toHaveBeenCalledTimes(3);
  expect(failed).toHaveBeenCalledTimes(1);
  expect(retry).toHaveBeenCalledTimes(1);
  expect(reopened).toHaveBeenCalledTimes(1);
  expect(painted.mock.calls.map(([image]) => image.data[0])).toEqual([38, 60]);
});
