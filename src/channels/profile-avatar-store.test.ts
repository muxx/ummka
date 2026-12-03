import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import {
  createProfileAvatarStore,
  type ProfileAvatarIdentity,
} from "./profile-avatar-store.ts";

const id = (index = 1) => String(index).padStart(26, "a");
const person = (version: number, index = 1) => ({
  id: id(index),
  lastPictureUpdate: version,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture(weight = 1) {
  const owner = new AbortController();
  const readProfileImage = vi.fn(
    async (
      { lastPictureUpdate }: ProfileAvatarIdentity,
      signal?: AbortSignal,
    ) => {
      signal?.throwIfAborted();
      return new Blob([String(lastPictureUpdate)]);
    },
  );
  const release = vi.fn();
  const prepare = vi.fn(
    async (
      source: Blob,
    ): Promise<{ url: string; weight: number; release: () => void }> => ({
      url: `blob:${await source.text()}`,
      weight,
      release,
    }),
  );
  const store = createProfileAvatarStore({
    lifetime: owner.signal,
    async prepareProfileImage(identity, signal) {
      const blob = await readProfileImage(identity, signal);
      signal.throwIfAborted();
      return prepare(blob);
    },
  });
  return { owner, readProfileImage, release, prepare, store };
}

async function shown(
  store: ReturnType<typeof createProfileAvatarStore>,
  version: number,
  index = 1,
) {
  await vi.waitFor(() =>
    expect(store.snapshot(person(version, index))).toBe(`blob:${version}`),
  );
}

test("coalesces visible copies, keeps warm photos offline, and avoids known default PNGs", async () => {
  const { store, readProfileImage, prepare } = fixture();
  const notify = vi.fn();
  const unsubscribe = store.watch(person(12), notify);
  const stop = store.watch(person(12), () => {});
  store.watch(person(0, 2), () => {});
  store.watch(person(-104, 3), () => {});
  expect(readProfileImage).not.toHaveBeenCalled();
  store.setOnline(true);
  await shown(store, 12);
  expect(readProfileImage).toHaveBeenCalledExactlyOnceWith(
    person(12),
    expect.any(AbortSignal),
  );
  expect(prepare).toHaveBeenCalledOnce();
  expect(notify).toHaveBeenCalledOnce();
  unsubscribe();
  stop();
  store.setOnline(false);
  expect(store.snapshot(person(12))).toBe("blob:12");
  store.watch(person(12), () => {});
  store.setOnline(true);
  expect(readProfileImage).toHaveBeenCalledOnce();
});

test("retained copies show the photo from the later confirmed profile even when the picture timestamp decreases", async () => {
  const { store } = fixture();
  const old = { ...person(200), nameObservation: "1" };
  const current = { ...person(100), nameObservation: "2" };
  store.setOnline(true);
  store.watch(old, () => {});
  await shown(store, 200);
  store.observe(current);
  await shown(store, 100);
  expect(store.snapshot(old)).toBe("blob:100");
});

test("a reset and later upload invalidate every copy without letting old profile versions return", async () => {
  const { store, readProfileImage, release } = fixture();
  store.setOnline(true);
  const changed = vi.fn();
  store.watch(person(12), changed);
  await shown(store, 12);
  store.observe(person(-14));
  expect(store.snapshot(person(12))).toBeUndefined();
  expect(release).toHaveBeenCalledOnce();
  store.watch(person(12), () => {});
  expect(readProfileImage).toHaveBeenCalledOnce();
  const stale = deferred<Blob>();
  readProfileImage.mockReturnValueOnce(stale.promise);
  store.observe(person(15));
  store.observe(person(16));
  await shown(store, 16);
  stale.resolve(new Blob(["15"]));
  await Promise.resolve();
  expect(store.snapshot(person(12))).toBe("blob:16");
  expect(changed).toHaveBeenCalled();
  expect(readProfileImage).toHaveBeenCalledTimes(3);
});

test("a confirmed refusal clears the account image and waits for a new eligibility observation", async () => {
  const { store, readProfileImage, release } = fixture();
  store.setOnline(true);
  const changed = vi.fn();
  store.watch(person(12), changed);
  await shown(store, 12);
  readProfileImage.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  store.observe(person(13));
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(3));
  expect(readProfileImage).toHaveBeenCalledTimes(2);
  expect(store.snapshot(person(12))).toBeUndefined();
  expect(release).toHaveBeenCalledOnce();
  const next = store.watch(person(13), () => {});
  next();
  expect(readProfileImage).toHaveBeenCalledTimes(2);
  store.observe(person(13));
  await shown(store, 13);
  store.revoke(id());
  expect(store.snapshot(person(13))).toBeUndefined();
  expect(release).toHaveBeenCalledTimes(2);
});

test("account retirement clears existing URLs and releases late decode output", async () => {
  const first = fixture();
  first.store.setOnline(true);
  first.store.watch(person(12), () => {});
  await shown(first.store, 12);
  const decoded = deferred<{
    url: string;
    weight: number;
    release: () => void;
  }>();
  first.prepare.mockReturnValueOnce(decoded.promise);
  first.store.watch(person(13, 2), () => {});
  await vi.waitFor(() => expect(first.prepare).toHaveBeenCalledTimes(2));
  first.owner.abort();
  expect(first.release).toHaveBeenCalledOnce();
  expect(first.store.snapshot(person(12))).toBeUndefined();
  const lateRelease = vi.fn();
  decoded.resolve({ url: "blob:late", weight: 1, release: lateRelease });
  await vi.waitFor(() => expect(lateRelease).toHaveBeenCalledOnce());
  expect(first.store.snapshot(person(13, 2))).toBeUndefined();
  const second = fixture();
  expect(second.store.snapshot(person(12))).toBeUndefined();
  second.store.setOnline(true);
  second.store.watch(person(12), () => {});
  await shown(second.store, 12);
  expect(second.readProfileImage).toHaveBeenCalledOnce();
});

test("caps active requests and cancels queued portraits that are no longer visible", async () => {
  const { store, readProfileImage } = fixture();
  const held = deferred<Blob>();
  readProfileImage.mockReturnValue(held.promise);
  store.setOnline(true);
  const stops = Array.from({ length: 7 }, (_, i) =>
    store.watch(person(i + 20, i), () => {}),
  );
  expect(readProfileImage).toHaveBeenCalledTimes(4);
  stops[4]();
  stops[5]();
  held.resolve(new Blob(["photo"]));
  await vi.waitFor(() => expect(readProfileImage).toHaveBeenCalledTimes(5));
  expect(readProfileImage.mock.calls.map(([identity]) => identity.id)).toEqual([
    id(0),
    id(1),
    id(2),
    id(3),
    id(6),
  ]);
});

test("a quiet transport error leaves initials until a new presentation, then keeps the successful URL within budget", async () => {
  const { store, readProfileImage, release } = fixture(7 * 1024 * 1024);
  store.setOnline(true);
  readProfileImage.mockRejectedValueOnce(new TypeError("Network disconnected"));
  const leave = store.watch(person(12), () => {});
  await Promise.resolve();
  expect(store.snapshot(person(12))).toBeUndefined();
  expect(readProfileImage).toHaveBeenCalledOnce();
  leave();
  const next = store.watch(person(12), () => {});
  await shown(store, 12);
  next();
  store.watch(person(13, 2), () => {});
  await shown(store, 13, 2);
  expect(release).toHaveBeenCalledOnce();
  expect(store.snapshot(person(12))).toBeUndefined();
});

test("only an intersecting copy can schedule the photo; hidden copies still lose revoked images", async () => {
  const { store, readProfileImage } = fixture();
  let expose!: (visible: boolean) => void;
  const changed = vi.fn();
  const untrack = vi.fn();
  store.setOnline(true);
  const leave = store.watch(person(12), changed, (track) => {
    expose = track;
    return untrack;
  });
  expect(readProfileImage).not.toHaveBeenCalled();
  expose(true);
  await shown(store, 12);
  expose(false);
  expect(store.snapshot(person(12))).toBe("blob:12");
  store.revoke(id());
  expect(changed).toHaveBeenCalledTimes(2);
  expect(store.snapshot(person(12))).toBeUndefined();
  leave();
  expect(untrack).toHaveBeenCalledOnce();
  expose(true);
  expect(readProfileImage).toHaveBeenCalledOnce();
});

test("a signed 401 withdraws every previously confirmed portrait from that account", async () => {
  const { store, readProfileImage, release, owner } = fixture();
  store.setOnline(true);
  store.watch(person(12), () => {});
  await shown(store, 12);
  readProfileImage.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 401 })),
  );
  store.watch(person(13, 2), () => {});
  await vi.waitFor(() => expect(store.snapshot(person(12))).toBeUndefined());
  expect(release).toHaveBeenCalledOnce();
  expect(owner.signal.aborted).toBe(false);
  store.watch(person(14, 3), () => {});
  expect(readProfileImage).toHaveBeenCalledTimes(2);
});

test("mounted offscreen rows do not evict the only warm portrait", async () => {
  const { store, readProfileImage, release } = fixture();
  store.setOnline(true);
  const leave = store.watch(person(12), () => {});
  await shown(store, 12);
  const offscreen = Array.from({ length: 100 }, (_, index) =>
    store.watch(
      person(13, index + 2),
      () => {},
      () => () => {},
    ),
  );
  leave();
  expect(store.snapshot(person(12))).toBe("blob:12");
  expect(readProfileImage).toHaveBeenCalledOnce();
  const reopen = store.watch(person(12), () => {});
  expect(store.snapshot(person(12))).toBe("blob:12");
  expect(readProfileImage).toHaveBeenCalledOnce();
  reopen();
  for (const stop of offscreen) stop();
  store.close();
  expect(release).toHaveBeenCalledOnce();
});

test("picture events update only existing portraits, preserve denials and abort superseded bytes", async () => {
  const { store, readProfileImage } = fixture();
  const older = deferred<Blob>();
  store.setOnline(true);
  store.watch(person(0), () => {});
  store.watch(person(0), () => {});
  let reveal!: (visible: boolean) => void;
  store.watch(
    person(0, 2),
    () => {},
    (setVisible) => {
      reveal = setVisible;
      return () => {};
    },
  );

  store.pictureChanged(person(10, 3));
  store.pictureChanged(person(10, 2));
  expect(readProfileImage).not.toHaveBeenCalled();
  readProfileImage.mockReturnValueOnce(older.promise);
  store.pictureChanged(person(11));
  const oldSignal = readProfileImage.mock.calls[0][1];
  store.pictureChanged(person(11));
  expect(readProfileImage).toHaveBeenCalledOnce();
  store.pictureChanged(person(12));
  expect(oldSignal?.aborted).toBe(true);
  await shown(store, 12);
  older.resolve(new Blob(["11"]));
  await Promise.resolve();
  expect(store.snapshot(person(0))).toBe("blob:12");

  store.pictureChanged(person(-13));
  expect(store.snapshot(person(0))).toBeUndefined();
  expect(readProfileImage).toHaveBeenCalledTimes(2);
  store.revoke(id());
  store.pictureChanged(person(14));
  store.project(person(14));
  expect(readProfileImage).toHaveBeenCalledTimes(2);
  store.observe(person(14));
  await shown(store, 14);

  reveal(true);
  await shown(store, 10, 2);
  expect(readProfileImage.mock.calls.map(([key]) => key)).toEqual([
    person(11),
    person(12),
    person(14),
    person(10, 2),
  ]);
});
