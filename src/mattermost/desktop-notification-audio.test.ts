import { afterEach, expect, test, vi } from "vitest";
import { desktopNotificationAudio } from "./desktop-notification-audio.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("plays one selected MP3 across accounts every three seconds", async () => {
  const play = vi.fn(async () => {});
  const urls: string[] = [];
  vi.stubGlobal(
    "Audio",
    class {
      play = play;
      pause() {}
      removeAttribute() {}
      load() {}
      constructor(src: string) {
        urls.push(src);
      }
    },
  );
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  const audio = desktopNotificationAudio();
  audio.play("bing");
  now.mockReturnValue(2999);
  audio.play("hello");
  now.mockReturnValue(3000);
  audio.play("crackle");
  expect(urls).toEqual([
    "/sounds/notifications/bing.mp3",
    "/sounds/notifications/crackle.mp3",
  ]);
  expect(play).toHaveBeenCalledTimes(2);
});

test("system sound shares the interval and a rejected submission releases it", async () => {
  const audio = desktopNotificationAudio();
  const post = vi.fn(async (_sound?: string) => true);
  await audio.submit(undefined, post);
  await audio.submit("starling", post);
  post.mockResolvedValueOnce(false);
  expect(await audio.submit("bing", post)).toBe(false);
  expect(await audio.submit("ripple", post)).toBe(true);
  await audio.submit("hello", post);
  const player = vi.fn();
  vi.stubGlobal("Audio", player);
  audio.play("hello");
  expect(player).not.toHaveBeenCalled();
  expect(post.mock.calls.map(([sound]) => sound)).toEqual([
    undefined,
    undefined,
    "bing",
    "ripple",
    undefined,
  ]);
});
