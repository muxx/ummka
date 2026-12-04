import { expect, test, vi } from "vitest";
import { messageMediaOperation } from "./message-media-operation.ts";

const ipc = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: ipc }));

test("closing a viewer cancels only its prepared native request, including during preparation", async () => {
  for (const alreadyPrepared of [false, true]) {
    ipc.mockReset();
    const owner = new AbortController();
    let prepare!: (id: number) => void;
    let finish!: () => void;
    ipc.mockImplementation((method: string) => {
      if (method === "prepare_message_media")
        return new Promise<number>((done) => {
          prepare = done;
        });
      if (method === "save_message_media")
        return new Promise<void>((done) => {
          finish = done;
        });
      if (method === "close_message_media") return Promise.resolve();
      throw Error("Unexpected command");
    });
    const result = messageMediaOperation(
      1,
      "save_message_media",
      { source: { kind: "image", path: "frame" } },
      owner.signal,
    );
    if (alreadyPrepared) {
      prepare(2);
      await vi.waitFor(() =>
        expect(ipc).toHaveBeenCalledWith(
          "save_message_media",
          expect.objectContaining({ operation: 2 }),
        ),
      );
    }
    owner.abort();
    if (alreadyPrepared) {
      finish();
      await result;
    } else {
      prepare(2);
      await expect(result).rejects.toMatchObject({ name: "AbortError" });
      expect(ipc).not.toHaveBeenCalledWith(
        "save_message_media",
        expect.anything(),
      );
    }
    expect(
      ipc.mock.calls.filter(([method]) => method === "close_message_media"),
    ).toEqual([["close_message_media", { rid: 1, operation: 2 }]]);
  }
});
