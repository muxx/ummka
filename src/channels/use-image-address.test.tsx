import { act, render } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { ImageSources } from "../mattermost/account-image-sources.ts";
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
