import { expect, test, vi } from "vitest";
import { shareThreadPage } from "./shared-thread-page.ts";
import type { ThreadPageRequest } from "./thread-page.ts";

const query: ThreadPageRequest = {
  channelId: "channel",
  rootId: "root",
  collapsedThreads: true,
  direction: "up",
};

test("a departing visit releases only its own interest in the signed page", async () => {
  let finish!: (value: string) => void;
  const fetch = vi.fn(
    (_query: ThreadPageRequest, _signal: AbortSignal) =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  const read = shareThreadPage(fetch, new AbortController().signal);
  const visit = new AbortController();
  const foreground = read(query, visit.signal);
  const fill = read({ ...query, perPage: 60 });
  expect(fetch).toHaveBeenCalledOnce();
  visit.abort();
  await expect(foreground).rejects.toMatchObject({ name: "AbortError" });
  expect(fetch.mock.calls[0][1].aborted).toBe(false);
  finish("signed");
  await expect(fill).resolves.toBe("signed");
});

test("reopening after the last reader cancels starts a fresh observation", async () => {
  const fetch = vi.fn(
    (_query: ThreadPageRequest, signal: AbortSignal) =>
      new Promise<void>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      ),
  );
  const account = new AbortController();
  const read = shareThreadPage(fetch, account.signal);
  const closing = new AbortController();
  const first = read(query, closing.signal);
  closing.abort();
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  expect(fetch.mock.calls[0][1].aborted).toBe(true);
  const second = read(query);
  const other = read({ ...query, direction: "down" });
  expect(fetch).toHaveBeenCalledTimes(3);
  account.abort();
  await Promise.all(
    [second, other].map((result) =>
      expect(result).rejects.toMatchObject({ name: "AbortError" }),
    ),
  );
});
