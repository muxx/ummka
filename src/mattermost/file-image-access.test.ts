import { type Channel, invoke } from "@tauri-apps/api/core";
import { expect, test, vi } from "vitest";
import { fileImageAccess } from "./file-image-access.ts";

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class<T> {
    constructor(public onmessage: (value: T) => void) {}
  },
  invoke: vi.fn(),
}));

test("the first subscriber installs one stream and an older initial snapshot cannot replace a change", async () => {
  const life = new AbortController();
  const access = fileImageAccess(3, life.signal);
  let attached!: (value: unknown) => void;
  vi.mocked(invoke)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        attached = resolve;
      }),
    )
    .mockResolvedValue(undefined);
  const tile = access("photo"),
    gallery = access("photo");
  const notifyTile = vi.fn(),
    notifyGallery = vi.fn();
  const closeTile = tile.subscribe(notifyTile),
    closeGallery = gallery.subscribe(notifyGallery);
  expect(invoke).toHaveBeenCalledOnce();
  const args = vi.mocked(invoke).mock.calls[0][1];
  if (!args || !("changes" in args)) throw new Error("Missing file channel");
  const stream = args.changes as Channel<{
    revision: number;
    denied: boolean;
  }>;
  stream.onmessage({ revision: 2, denied: true });
  attached([7, { revision: 0, denied: false }]);
  await Promise.resolve();
  expect(tile.getSnapshot()?.denied).toBe(true);
  closeGallery();
  stream.onmessage({ revision: 4, denied: false });
  expect(tile.getSnapshot()).toEqual({
    revision: 4,
    denied: false,
    recovery: 4,
  });
  expect(notifyTile).toHaveBeenCalledTimes(2);
  expect(notifyGallery).toHaveBeenCalledOnce();
  closeTile();
  expect(invoke).toHaveBeenLastCalledWith("unwatch_file_image", {
    rid: 3,
    subscription: 7,
  });
});

test.each(["initial", "change"] as const)(
  "an allowed %s snapshot distinguishes reopening from live recovery",
  async (first) => {
    let reply!: (
      value: [number, { revision: number; denied: boolean }],
    ) => void;
    vi.mocked(invoke)
      .mockClear()
      .mockReturnValueOnce(
        new Promise((resolve) => {
          reply = resolve;
        }),
      );
    const file = fileImageAccess(3, new AbortController().signal)("photo");
    const close = file.subscribe(() => {});
    const args = vi.mocked(invoke).mock.calls[0][1];
    if (!args || !("changes" in args)) throw new Error("Missing file channel");
    const stream = args.changes as Channel<{
      revision: number;
      denied: boolean;
    }>;
    if (first === "change") stream.onmessage({ revision: 4, denied: false });
    reply([
      3,
      first === "initial"
        ? { revision: 4, denied: false }
        : { revision: 2, denied: true },
    ]);
    await Promise.resolve();
    expect(file.getSnapshot()).toEqual({
      revision: 4,
      denied: false,
      recovery: first === "change" ? 4 : 0,
    });
    close();
  },
);
