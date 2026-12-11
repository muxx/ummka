import { act, fireEvent, render } from "@testing-library/react";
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
}: {
  sources: ImageSources;
  lifetime: AbortSignal;
}) {
  const { target, address } = useImageAddress(sources, source, lifetime);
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

function Photo({
  sources,
  source,
  lifetime,
}: {
  sources: ImageSources;
  source: ImageTarget;
  lifetime: AbortSignal;
}) {
  const { target, address, imageFailed, imageLoaded } = useImageAddress(
    sources,
    source,
    lifetime,
    true,
  );
  return (
    <span ref={target}>
      {address && (
        <img
          alt=""
          src={address.url}
          onLoad={imageLoaded}
          onError={() => void imageFailed()}
        />
      )}
    </span>
  );
}

test("a signed image refusal withdraws both mounted sizes for the same account and file", async () => {
  const life = new AbortController().signal;
  const target = (variant: "preview" | "thumbnail"): ImageTarget => ({
    kind: "attachment",
    request: {
      fileId: "a".repeat(26),
      variant,
      access: "obtain",
      maxWidth: 128,
      maxHeight: 128,
    },
  });
  const image = {
    url: "test-image",
    result: async () => ({ status: 403, picture: null }),
  };
  const account = { peek: () => image, acquire: async () => image };
  const thumb = target("thumbnail"),
    preview = target("preview");
  const otherAccount = { ...account };
  const photos = (image: ImageTarget) => (
    <>
      <Photo lifetime={life} sources={account} source={thumb} />
      <Photo lifetime={life} sources={account} source={image} />
      <Photo lifetime={life} sources={otherAccount} source={thumb} />
    </>
  );
  const view = render(photos(preview));
  try {
    const before = Array.from(view.container.querySelectorAll("img"));
    expect(before).toHaveLength(3);
    await act(async () => fireEvent.error(before[1]));
    expect(Array.from(view.container.querySelectorAll("img"))).toEqual([
      before[2],
    ]);
    view.rerender(photos(target("preview")));
    expect(view.container.querySelectorAll("img")).toHaveLength(2);
    await act(async () =>
      fireEvent.load(view.container.querySelectorAll("img")[0]),
    );
    expect(view.container.querySelectorAll("img")).toHaveLength(3);
  } finally {
    view.unmount();
  }
});
