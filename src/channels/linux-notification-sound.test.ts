import { afterEach, expect, test, vi } from "vitest";
import { createLinuxNotificationSound } from "./linux-notification-sound.ts";

afterEach(() => vi.unstubAllGlobals());

test("only the current selection starts, even if an earlier track finishes decoding last", async () => {
  const sources: { start: ReturnType<typeof vi.fn>; onended?: () => void }[] =
    [];
  const decodes: (() => void)[] = [];
  const close = vi.fn(async () => {});
  vi.stubGlobal(
    "AudioContext",
    class {
      close = close;
      resume = async () => {};
      decodeAudioData = () => new Promise<void>((done) => decodes.push(done));
      createBufferSource() {
        const source = { start: vi.fn(), connect: vi.fn() };
        sources.push(source);
        return source;
      }
    },
  );
  const fetchTrack = vi.fn(async () => new Response(new Uint8Array([1])));
  vi.stubGlobal("fetch", fetchTrack);
  const player = createLinuxNotificationSound();
  const first = player.play("/bing.mp3");
  await vi.waitFor(() => expect(decodes).toHaveLength(1));
  const second = player.play("/crackle.mp3");
  await vi.waitFor(() => expect(decodes).toHaveLength(2));
  decodes[1]();
  await second;
  decodes[0]();
  await first;
  expect(sources).toHaveLength(1);
  expect(sources[0].start).toHaveBeenCalledOnce();
  sources[0].onended?.();
  player.stop();
  expect(close).toHaveBeenCalledTimes(2);
  expect(fetchTrack).toHaveBeenLastCalledWith(
    "/crackle.mp3",
    expect.anything(),
  );
});
