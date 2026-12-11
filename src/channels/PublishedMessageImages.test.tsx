import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  CardImagePostUnavailable,
  CardImageTemporarilyUnavailable,
} from "../mattermost/card-image-frame.ts";
import type { IntegrationCard } from "../mattermost/integration-cards.ts";
import { ChannelTimeline } from "./ChannelTimeline.tsx";
import { MediaPreferences } from "./PostImageDisclosure.tsx";
import { CardImageConnection } from "./PublishedCardImages.tsx";
import { PublishedPostBody, PublishedPostCards } from "./PublishedPostBody.tsx";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";

const observers = new Set<(visible: boolean) => void>();
const channelId = "c".repeat(26);
const id = "p".repeat(26);
const target = { channelId, id, updateAt: 400 };
const cat =
  "https://chat.example.test/api/v4/image?url=https%3A%2F%2Fm.test%2Fcat.gif";
const dog = "https://m.test/dog.png";

const sample = (red: number) => {
  const image = new Image();
  image.src = `ummka-image://localhost/${red}`;
  return {
    image,
    originalDigest: "same-original",
    sourceWidth: 24,
    sourceHeight: 48,
    format: "image/gif" as const,
    url: image.src,
  };
};

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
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
});
afterEach(() => {
  cleanup();
  observers.clear();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function show() {
  act(() => {
    for (const observe of observers) observe(true);
  });
}

type Connection = NonNullable<
  ComponentProps<typeof CardImageConnection>["value"]
>["connection"];

function account(readImage: ReturnType<typeof vi.fn>) {
  return {
    openCardImageView: vi.fn().mockResolvedValue({ readImage, close: vi.fn() }),
  };
}

function body(
  connection: Connection | null,
  message: string,
  {
    imageTarget = target,
    wrap = (content) => content,
  }: {
    imageTarget?: typeof target | null;
    wrap?: (content: ReactNode) => ReactNode;
  } = {},
) {
  const contents = (
    <PublishedLinkNavigation.Provider
      value={{ serverUrl: "https://chat.example.test", open: vi.fn() }}
    >
      <PublishedPostBody
        message={message}
        imageTarget={imageTarget ?? undefined}
        locale="en"
        authorName="Vera"
      />
    </PublishedLinkNavigation.Provider>
  );
  return wrap(
    connection ? (
      <CardImageConnection value={{ connection, modal() {} }}>
        {contents}
      </CardImageConnection>
    ) : (
      contents
    ),
  );
}

test("a Markdown image in a signed post is shown within its paragraph", async () => {
  const readImage = vi.fn().mockResolvedValue(sample(1));
  const connection = account(readImage);
  const { container } = render(body(connection, `Look ![cat](${cat}) here`));
  expect(connection.openCardImageView).not.toHaveBeenCalled();
  show();
  const open = await screen.findByRole("button", { name: "Open image: cat" });
  expect(open.querySelector("img")?.src).toBe(sample(1).url);
  expect(connection.openCardImageView).toHaveBeenCalledWith(
    { channelId, postId: id },
    expect.any(AbortSignal),
  );
  expect(readImage).toHaveBeenCalledWith(
    expect.objectContaining({ url: cat, updateAt: 400 }),
    expect.any(AbortSignal),
  );
  expect(readImage.mock.calls[0][0]).not.toHaveProperty("card");
  const paragraph = container.querySelector("p");
  expect(paragraph?.textContent).toContain("Look");
  expect(paragraph?.contains(open)).toBe(true);
  // Phrasing content only, so the paragraph stays valid HTML.
  expect(paragraph?.querySelector("div")).toBeNull();
  expect(
    paragraph?.querySelector(".published-card-image--inline")?.tagName,
  ).toBe("SPAN");
  expect(screen.queryByRole("link", { name: "cat" })).toBeNull();
});

test("an image the signed post does not list stays a link", async () => {
  const readImage = vi.fn().mockResolvedValue(null);
  render(body(account(readImage), `![cat](${cat})`));
  show();
  const link = await screen.findByRole("link", { name: "cat" });
  expect(link.getAttribute("href")).toBe(cat);
  expect(screen.queryByRole("button")).toBeNull();
});

test("an unsupported image becomes its link, and a temporary failure offers Retry", async () => {
  const readImage = vi
    .fn()
    .mockRejectedValueOnce(new Error("Card image unavailable"))
    .mockRejectedValueOnce(new CardImageTemporarilyUnavailable())
    .mockResolvedValueOnce(sample(2));
  render(body(account(readImage), `![svg](${dog}) ![cat](${cat})`));
  show();
  await screen.findByRole("link", { name: "svg" });
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(screen.getByRole("alert").textContent).toBe(
    "Image could not be loaded",
  );
  fireEvent.click(retry);
  await screen.findByRole("button", { name: "Open image: cat" });
  expect(readImage).toHaveBeenCalledTimes(3);
  expect(readImage.mock.calls[2][0].url).toBe(cat);
});

test("lost access to the post turns every image back into a link", async () => {
  const readImage = vi.fn().mockRejectedValue(new CardImagePostUnavailable());
  render(body(account(readImage), `![cat](${cat}) ![dog](${dog})`));
  show();
  await screen.findByRole("link", { name: "cat" });
  await screen.findByRole("link", { name: "dog" });
  expect(screen.queryByRole("alert")).toBeNull();
});

test("several images in one message share a single native view", async () => {
  const readImage = vi
    .fn()
    .mockResolvedValueOnce(sample(1))
    .mockResolvedValueOnce(sample(2));
  const connection = account(readImage);
  render(body(connection, `![cat](${cat})\n\n- ![dog](${dog})`));
  show();
  await screen.findByRole("button", { name: "Open image: cat" });
  await screen.findByRole("button", { name: "Open image: dog" });
  expect(connection.openCardImageView).toHaveBeenCalledOnce();
  expect(readImage.mock.calls.map(([place]) => place.url)).toEqual([cat, dog]);
});

test("linked images, table cells and bodies without a signed target keep links", async () => {
  const readImage = vi.fn().mockResolvedValue(sample(1));
  const connection = account(readImage);
  const table = `| a |\n| - |\n| ![cell](${dog}) |`;
  const { rerender } = render(
    body(connection, `[![linked](${cat})](https://m.test/page)\n\n${table}`),
  );
  show();
  expect(screen.getByRole("link", { name: "linked" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "cell" })).toBeTruthy();
  // The composer preview, edit history and channel header render no target.
  rerender(body(connection, `![cat](${cat})`, { imageTarget: null }));
  show();
  expect(screen.getByRole("link", { name: "cat" })).toBeTruthy();
  rerender(body(null, `![cat](${cat})`));
  expect(screen.getByRole("link", { name: "cat" })).toBeTruthy();
  await act(async () => {});
  expect(connection.openCardImageView).not.toHaveBeenCalled();
  expect(readImage).not.toHaveBeenCalled();
});

test("collapsed previews keep an inline image closed until the reader expands it", async () => {
  const readImage = vi.fn().mockResolvedValue(sample(1));
  const wrap = (content: ReactNode) => (
    <MediaPreferences
      value={{ scope: "ummka:test:", collapsed: true, linkPreviews: true }}
    >
      {content}
    </MediaPreferences>
  );
  const { container } = render(
    body(account(readImage), `Before ![cat](${cat})`, { wrap }),
  );
  show();
  const expand = screen.getByRole("button", { name: "Expand cat" });
  expect(expand.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector("p div")).toBeNull();
  await act(async () => {});
  expect(readImage).not.toHaveBeenCalled();
  fireEvent.click(expand);
  show();
  await screen.findByRole("button", { name: "Open image: cat" });
  expect(screen.getByRole("button", { name: "Collapse cat" })).toBeTruthy();
  expect(
    localStorage.getItem(`ummka:test:${JSON.stringify([id, `inline:${cat}`])}`),
  ).toBe("true");
});

test("an absent image drops its Collapse control", async () => {
  const readImage = vi.fn().mockResolvedValue(null);
  const wrap = (content: ReactNode) => (
    <MediaPreferences
      value={{ scope: "ummka:test:", collapsed: false, linkPreviews: true }}
    >
      {content}
    </MediaPreferences>
  );
  render(body(account(readImage), `![cat](${cat})`, { wrap }));
  expect(screen.getByRole("button", { name: "Collapse cat" })).toBeTruthy();
  show();
  await screen.findByRole("link", { name: "cat" });
  expect(screen.queryByRole("button", { name: "Collapse cat" })).toBeNull();
});

test("a timeline post shows its Markdown image", async () => {
  const readImage = vi.fn().mockResolvedValue(sample(3));
  const connection = account(readImage);
  const post = {
    ...target,
    userId: "author",
    createAt: 400,
    editAt: 0,
    type: "",
    rootId: null,
    message: `![cat](${cat})`,
    messageSource: null,
    hashtags: "",
    isPinned: false,
  };
  render(
    <CardImageConnection value={{ connection, modal() {} }}>
      <ChannelTimeline
        channelId={channelId}
        page={{
          posts: [post],
          older: { kind: "end" },
          newer: { kind: "end" },
          firstInaccessiblePostTime: 0,
        }}
        locale="en"
        timeZone="UTC"
        offline={false}
        author={() => ({ name: "Vera" })}
      />
    </CardImageConnection>,
  );
  show();
  const article = await waitFor(() => {
    const open = screen.getByRole("button", { name: "Open image: cat" });
    return open.closest("article");
  });
  expect(article).not.toBeNull();
  expect(
    within(article as HTMLElement).queryByRole("link", { name: "cat" }),
  ).toBeNull();
  expect(readImage.mock.calls[0][0]).toMatchObject({ url: cat, updateAt: 400 });
});

function animated(red: number) {
  const still = sample(red);
  const moving = new Image();
  moving.src = `ummka-image://localhost/animation-${red}`;
  let decode!: (image: HTMLImageElement) => void;
  let fail!: (error: Error) => void;
  const decoded = new Promise<HTMLImageElement>((resolve, reject) => {
    decode = resolve;
    fail = reject;
  });
  const animate = vi.fn().mockReturnValue(decoded);
  return {
    frame: { ...still, animate },
    animate,
    finish: () => decode(moving),
    fail: () => fail(new Error("decode")),
    moving,
  };
}

function preferReducedMotion(reduce: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: reduce && query === "(prefers-reduced-motion: reduce)",
      addEventListener() {},
      removeEventListener() {},
    })),
  );
}

test("an animated GIF replaces its still image once the animation decodes", async () => {
  preferReducedMotion(false);
  const gif = animated(1);
  render(body(account(vi.fn().mockResolvedValue(gif.frame)), `![cat](${cat})`));
  show();
  const open = await screen.findByRole("button", { name: "Open image: cat" });
  await waitFor(() => expect(gif.animate).toHaveBeenCalledOnce());
  expect(open.querySelector("img")?.src).toBe(gif.frame.url);
  await act(async () => gif.finish());
  expect(open.querySelector("img")?.src).toBe(gif.moving.src);
  expect(screen.queryByText("GIF")).toBeNull();
  const signal: AbortSignal = gif.animate.mock.calls[0][0];
  expect(signal.aborted).toBe(false);
  cleanup();
  expect(signal.aborted).toBe(true);
});

test("a GIF whose animation fails to decode keeps its still image", async () => {
  preferReducedMotion(false);
  const gif = animated(2);
  render(body(account(vi.fn().mockResolvedValue(gif.frame)), `![cat](${cat})`));
  show();
  const open = await screen.findByRole("button", { name: "Open image: cat" });
  await waitFor(() => expect(gif.animate).toHaveBeenCalledOnce());
  await act(async () => gif.fail());
  expect(open.querySelector("img")?.src).toBe(gif.frame.url);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("with reduced motion a GIF stays still and marked until the reader opens it", async () => {
  preferReducedMotion(true);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  const gif = animated(3);
  render(body(account(vi.fn().mockResolvedValue(gif.frame)), `![cat](${cat})`));
  show();
  const open = await screen.findByRole("button", { name: "Open image: cat" });
  expect(screen.getByText("GIF").getAttribute("aria-hidden")).toBe("true");
  await act(async () => {});
  expect(gif.animate).not.toHaveBeenCalled();
  expect(open.querySelector("img")?.src).toBe(gif.frame.url);
  fireEvent.click(open);
  const dialog = screen.getByRole("dialog");
  expect(dialog.querySelector("img")).toBe(gif.frame.image);
  await waitFor(() => expect(gif.animate).toHaveBeenCalledOnce());
  await act(async () => gif.finish());
  expect(dialog.querySelector("img")).toBe(gif.moving);
  expect(gif.moving.alt).toBe("cat");
  expect(open.querySelector("img")?.src).toBe(gif.frame.url);
});

test("a still image that does not animate shows no GIF marker", async () => {
  preferReducedMotion(true);
  render(body(account(vi.fn().mockResolvedValue(sample(4))), `![cat](${cat})`));
  show();
  await screen.findByRole("button", { name: "Open image: cat" });
  expect(screen.queryByText("GIF")).toBeNull();
});

function cards(connection: Connection, card: IntegrationCard) {
  return (
    <CardImageConnection value={{ connection, modal() {} }}>
      <PublishedPostCards
        cards={[card]}
        post={target}
        locale="en"
        authorName="Vera"
      />
    </CardImageConnection>
  );
}

const gifLink: IntegrationCard = {
  linkPreview: { kind: "image" },
  fields: [],
  image: { url: cat },
};

test("an image link preview animates when the host marks it animated", async () => {
  preferReducedMotion(false);
  const gif = animated(5);
  render(cards(account(vi.fn().mockResolvedValue(gif.frame)), gifLink));
  show();
  const open = await screen.findByRole("button", { name: "Open image: Image" });
  await waitFor(() => expect(gif.animate).toHaveBeenCalledOnce());
  await act(async () => gif.finish());
  expect(open.querySelector("img")?.src).toBe(gif.moving.src);
});

test("with reduced motion an image link preview stays still and marked", async () => {
  preferReducedMotion(true);
  const gif = animated(6);
  render(cards(account(vi.fn().mockResolvedValue(gif.frame)), gifLink));
  show();
  const open = await screen.findByRole("button", { name: "Open image: Image" });
  expect(screen.getByText("GIF")).toBeTruthy();
  await act(async () => {});
  expect(gif.animate).not.toHaveBeenCalled();
  expect(open.querySelector("img")?.src).toBe(gif.frame.url);
});

test("integration card and site preview images without an animation stay still", async () => {
  preferReducedMotion(false);
  for (const card of [
    { title: "Build", fields: [], image: { url: cat } },
    {
      title: "Page",
      linkPreview: { kind: "opengraph" as const, href: "https://m.test/page" },
      fields: [],
      image: { url: cat },
    },
  ]) {
    const readImage = vi.fn().mockResolvedValue(sample(7));
    const { unmount } = render(cards(account(readImage), card));
    show();
    await waitFor(() => expect(readImage).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(document.querySelector("img")?.src).toBe(sample(7).url),
    );
    expect(screen.queryByText("GIF")).toBeNull();
    unmount();
  }
});
