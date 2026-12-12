import { act, render } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type {
  ImageSources,
  ImageTarget,
} from "../mattermost/account-image-sources.ts";
import { useImageAddress } from "./use-image-address.ts";

const source = { kind: "emoji", id: "a".repeat(26) } as const;
function Tile({
  sources,
  lifetime,
  image = source,
  requested = false,
}: {
  sources: ImageSources;
  lifetime: AbortSignal;
  image?: ImageTarget;
  requested?: boolean;
}) {
  const { target, address } = useImageAddress(
    sources,
    image,
    lifetime,
    requested,
  );
  return (
    <span ref={target}>{address && <img alt="" src={address.url} />}</span>
  );
}

test("a retained picker image waits for its own tile to intersect", async () => {
  let intersect!: (
    entries: { isIntersecting?: boolean; intersectionRatio?: number }[],
  ) => void;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: typeof intersect) {
        intersect = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const image = {
    url: "http://ummka-image.localhost/retained",
    result: async () => null,
  };
  const sources = { peek: () => image, acquire: vi.fn(async () => image) };
  const lifetime = new AbortController().signal;

  const view = render(<Tile sources={sources} lifetime={lifetime} />);
  try {
    await act(async () => intersect([{ isIntersecting: false }]));
    expect(view.container.querySelector("img")).toBeNull();
    expect(sources.acquire).not.toHaveBeenCalled();
    await act(async () => intersect([{ intersectionRatio: 1 }]));
    expect(view.container.querySelector("img")?.src).toBe(image.url);
    expect(sources.acquire).toHaveBeenCalledOnce();
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
});

test("two open views renew their image URLs after the file becomes available again", async () => {
  const request = {
    kind: "attachment",
    request: {
      fileId: "a".repeat(26),
      variant: "thumbnail",
      access: "cache",
      maxWidth: 80,
      maxHeight: 80,
    },
  } as const;
  type Access = { revision: number; denied: boolean; recovery: number };
  let snapshot: Access | undefined;
  const listeners = new Set<() => void>();
  const sources: ImageSources = {
    fileAccess: () => ({
      getSnapshot: () => snapshot,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    }),
    peek: () => undefined,
    acquire: async (target) => ({
      url:
        "https://example.test/" +
        (target.kind === "attachment" ? (target.revision ?? 0) : 0),
      result: async () => null,
    }),
  };
  const life = new AbortController().signal;
  const photo = (
    <Tile sources={sources} image={request} lifetime={life} requested />
  );
  async function send(next: Access) {
    await act(async () => {
      snapshot = next;
      for (const listener of listeners) listener();
    });
  }
  const tile = render(photo),
    gallery = render(photo);
  expect(tile.container.querySelector("img")).toBeNull();
  await send({ revision: 0, denied: false, recovery: 0 });
  for (const view of [tile, gallery])
    expect(view.container.querySelector("img")?.src).toBe(
      "https://example.test/0",
    );
  await send({ revision: 2, denied: true, recovery: 0 });
  for (const view of [tile, gallery])
    expect(view.container.querySelector("img")).toBeNull();
  gallery.unmount();
  const secondTile = render(photo);
  expect(secondTile.container.querySelector("img")).toBeNull();
  await send({ revision: 4, denied: false, recovery: 4 });
  for (const view of [tile, secondTile])
    expect(view.container.querySelector("img")?.src).toBe(
      "https://example.test/4",
    );
});
