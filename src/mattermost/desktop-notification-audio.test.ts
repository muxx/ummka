import { afterEach, expect, test, vi } from "vitest";
import { desktopNotificationAudio } from "./desktop-notification-audio.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("plays one selected MP3 for accepted silent banners across accounts every three seconds", async () => {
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
  const post = vi.fn(async (_sound?: string) => true);
  const allowed = async () => true;
  await audio("bing", true, post, allowed);
  now.mockReturnValue(2999);
  await audio("hello", true, post, allowed);
  now.mockReturnValue(3000);
  await audio("crackle", true, post, allowed);
  expect(post.mock.calls.map(([sound]) => sound)).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
  expect(post).toHaveBeenCalledTimes(3);
  expect(urls).toEqual([
    "/sounds/notifications/bing.mp3",
    "/sounds/notifications/crackle.mp3",
  ]);
  expect(play).toHaveBeenCalledTimes(2);
});

test("delegates to the OS without Focus access and respects silent, rejected and withdrawn banners", async () => {
  const audio = desktopNotificationAudio();
  const post = vi.fn(async (_sound?: string) => true);
  const allowed = vi.fn(async () => false);
  await audio(undefined, true, post, allowed);
  await audio("starling", true, post, allowed);
  post.mockResolvedValueOnce(false);
  expect(await audio("bing", true, post, allowed)).toBe(false);
  expect(await audio("bing", true, post, allowed)).toBe(true);
  await audio("ripple", false, post, allowed);
  await audio("hello", true, post, allowed);
  expect(post.mock.calls.map(([sound]) => sound)).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
    "ripple",
    undefined,
  ]);
  expect(allowed).toHaveBeenCalledOnce();
});

test("an unconfirmed banner does not prevent another account's accepted banner from sounding", async () => {
  const play = vi.fn(async () => {});
  vi.stubGlobal(
    "Audio",
    class {
      play = play;
    },
  );
  const audio = desktopNotificationAudio();
  let accept!: (accepted: boolean) => void;
  const first = new Promise<boolean>((resolve) => {
    accept = resolve;
  });
  const allowed = async () => true;
  const pending = audio("bing", true, () => first, allowed);
  await audio("hello", true, async () => true, allowed);
  expect(play).toHaveBeenCalledOnce();
  accept(true);
  await pending;
  expect(play).toHaveBeenCalledOnce();
});
