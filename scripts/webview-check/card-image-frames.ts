import { invoke } from "@tauri-apps/api/core";
import {
  openAccountRestConnection,
  openNativeRestConnection,
} from "../../src/mattermost/native-rest.ts";
import type { TeamSidebar } from "../../src/mattermost/team-sidebar.ts";
import { sidebarPreferences } from "../../src/mattermost/workspace-preferences.ts";
import {
  cardFrameOwner,
  cardFramePeer,
  cardFrameRetiringTarget,
  cardFrameTarget,
  cardFrameTeam,
} from "./card-image-fixture.ts";

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;
type Frame = NonNullable<
  Awaited<
    ReturnType<Awaited<ReturnType<Account["openCardImageView"]>>["readFrame"]>
  >
>;
const initial = {
  updateAt: 41,
  card: 0,
  role: "image" as const,
  maxWidth: 48,
  maxHeight: 48,
};
const edited = { ...initial, updateAt: 42 };
const signedSidebar: TeamSidebar["data"] = {
  categories: [],
  channels: [
    {
      id: cardFrameTarget.channelId,
      kind: "P",
      name: "image-fixture",
      displayName: "Image fixture",
      header: "",
      purpose: "",
      createAt: 1,
      deleteAt: 0,
      lastPostAt: 41,
      lastRootPostAt: 41,
      totalMsgCount: 1,
      totalMsgCountRoot: 1,
      lastViewedAt: 0,
      msgCount: 0,
      msgCountRoot: 0,
      mentionCount: 0,
      mentionCountRoot: 0,
      urgentMentionCount: 0,
      muted: false,
    },
  ],
};

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

function sample(
  frame: Frame,
  x: number,
  y: number,
  expected: number[],
  delta = 0,
) {
  const i = (y * frame.width + x) * 4;
  const actual = frame.pixels.slice(i, i + 4);
  check(
    expected.every(
      (value, channel) => Math.abs(value - actual[channel]) <= delta,
    ),
    `Card pixel ${x},${y}: ${actual} expected ${expected}`,
  );
}

function checkPng(frame: Frame | null) {
  check(
    frame?.format === "image/png" &&
      frame.sourceWidth === 4 &&
      frame.sourceHeight === 2 &&
      frame.width === 4 &&
      frame.height === 2,
    "Wrong PNG card bounds",
  );
  sample(frame, 0, 0, [255, 0, 0, 255]);
  sample(frame, 0, 1, [12, 50, 100, 255]);
  sample(frame, 1, 0, [0, 255, 0, 128]);
}

function checkJpeg(frame: Frame | null, width = 24, height = 48) {
  check(
    frame?.format === "image/jpeg" &&
      frame.sourceWidth === 24 &&
      frame.sourceHeight === 48 &&
      frame.width === width &&
      frame.height === height,
    "Wrong oriented JPEG card bounds",
  );
  sample(
    frame,
    Math.floor(width / 4),
    Math.floor(height / 4),
    [5, 30, 210, 255],
    6,
  );
  sample(
    frame,
    Math.floor((width * 3) / 4),
    Math.floor((height * 3) / 4),
    [20, 180, 7, 255],
    6,
  );
}

async function rejected(promise: Promise<unknown>, ...expected: string[]) {
  try {
    await promise;
  } catch (error) {
    const kind =
      error && typeof error === "object" && "kind" in error
        ? error.kind
        : error;
    check(
      typeof kind === "string" && expected.includes(kind),
      `Card frame expected ${expected}, received ${String(kind)}`,
    );
    return;
  }
  throw Error(`Card frame unexpectedly succeeded while expecting ${expected}`);
}

async function command(account: Account, action = "counts", slot = "") {
  const query = new URLSearchParams({ action, slot });
  const response = await account.fetchApi(
    `${account.basePath}/api/v4/system/ping?${query}`,
  );
  check(response.ok, `Card fixture command ${action} failed`);
  return (await response.json()) as {
    posts: number;
    files: Record<string, number>;
  };
}

type PictureResult = {
  status: number;
  picture: { sourceWidth: number; sourceHeight: number; format: number };
};

async function readGrantFrame(url: string): Promise<Frame> {
  const path = new URL(url).pathname.slice(1);
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.src = url;
  await img.decode();
  const result = await invoke<PictureResult>("image_source_result", { path });
  check(result?.status === 200, "Wrong card URL status");
  const { sourceWidth, sourceHeight, format: tag } = result.picture;
  const format =
    tag === 1
      ? "image/png"
      : tag === 2
        ? "image/jpeg"
        : tag === 4
          ? "image/webp"
          : undefined;
  check(format, `Unexpected card source format ${tag}`);
  const width = img.naturalWidth;
  const height = img.naturalHeight;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  check(context, "Missing canvas");
  context.drawImage(img, 0, 0);
  return {
    sourceWidth,
    sourceHeight,
    width,
    height,
    format,
    pixels: context.getImageData(0, 0, width, height).data,
  };
}

export async function checkRedCardPixel(url: string) {
  sample(await readGrantFrame(url), 0, 0, [255, 0, 0, 255]);
}

export async function checkCardImageFrames(port: string) {
  const base = `https://127.0.0.1:${port}/card-frames`;
  const account = await openAccountRestConnection(base, cardFrameOwner);
  const peer = await openAccountRestConnection(`${base}-peer`, cardFramePeer);
  const unsigned = await openNativeRestConnection(base);
  try {
    await rejected(
      invoke("open_card_image_view", {
        rid: unsigned.rid,
        target: cardFrameTarget,
      }),
      "closed",
    );
    const failed = await account.openCardImageView(cardFrameTarget);
    await command(account, "arm-failing-post", "post");
    const failures = Promise.all([
      rejected(failed.readFrame(initial), "unexpectedStatus"),
      rejected(
        failed.readFrame({ ...initial, role: "thumbnail" }),
        "unexpectedStatus",
      ),
    ]);
    await command(account, "wait", "post");
    await command(account, "release", "post");
    await failures;
    await command(account, "closed", "post");
    const refusal = await command(account);
    check(
      refusal.posts === 1 && Object.keys(refusal.files).length === 0,
      "A shared post failure repeated automatically",
    );
    await failed.close();
    // An explicit retry opens a new observation of the same visible version.
    const a = await account.openCardImageView(cardFrameTarget);
    const b = await account.openCardImageView(cardFrameTarget);
    await command(account, "arm", "post");
    const cold = new AbortController();
    const firstSlot = rejected(a.readFrame(initial, cold.signal), "cancelled");
    await command(account, "wait", "post");
    const secondSlot = a.readFrame({
      ...initial,
      role: "thumbnail",
      maxWidth: 12,
      maxHeight: 24,
    });
    cold.abort("cancelled");
    await firstSlot;
    const awaitingPost = await command(account);
    check(
      Object.keys(awaitingPost.files).length === 0,
      "A role delivered before the shared exact post response",
    );
    await command(account, "release", "post");
    checkJpeg(await secondSlot, 12, 24);
    await command(account, "closed", "post");
    checkPng(await a.readFrame(initial));
    checkPng(await a.readFrame(initial));
    check(
      (await a.readFrame({ ...initial, role: "footerIcon" })) === null,
      "Absent role",
    );
    check((await a.readFrame({ ...initial, card: 9 })) === null, "Absent card");
    const first = await command(account);
    check(
      first.posts === 2 && first.files.a === 2 && first.files.b === 1,
      `Cancelling the first slot or rerendering repeated the exact GET: ${JSON.stringify(first)}`,
    );

    checkJpeg(await b.readFrame({ ...initial, card: 1 }));
    await rejected(a.readFrame({ ...initial, card: 2 }), "unsupported");
    await rejected(a.readFrame({ ...initial, card: 3 }), "unexpectedStatus");
    const webp = await a.readFrame({ ...initial, card: 4 });
    check(
      webp?.format === "image/webp" &&
        webp.sourceWidth === 24 &&
        webp.sourceHeight === 48 &&
        webp.width === 24 &&
        webp.height === 48,
      "Wrong format or EXIF bounds for the signed WebP",
    );
    sample(webp, 6, 12, [14, 38, 220, 255], 2);
    checkJpeg(await a.readFrame({ ...initial, card: 1 }));
    check(
      (await command(account)).posts === 3,
      "Two views must independently confirm the post",
    );

    const closing = await account.openCardImageView(cardFrameTarget);
    await command(account, "arm", "post");
    const closedBeforeDecode = rejected(
      closing.readFrame(initial),
      "cancelled",
    );
    await command(account, "wait", "post");
    await closing.close();
    await closedBeforeDecode;
    // No fixture reply is released: closing the view must end the signed GET itself.
    await command(account, "closed", "post");

    const stop = new AbortController();
    await command(account, "arm", "a");
    const cancelled = rejected(a.readFrame(initial, stop.signal), "cancelled");
    await command(account, "wait", "a");
    await command(account, "arm", "b");
    const unaffected = b.readFrame({ ...initial, card: 1 });
    await command(account, "wait", "b");
    stop.abort("cancelled");
    await cancelled;
    await command(account, "closed", "a");
    await command(account, "release", "b");
    checkJpeg(await unaffected);
    await command(account, "closed", "b");

    await command(account, "arm", "a");
    const superseded = rejected(a.readFrame(initial), "superseded");
    await command(account, "wait", "a");
    await command(account, "edit");
    checkJpeg(await a.readFrame(edited));
    await superseded;
    await command(account, "closed", "a");
    await rejected(a.readFrame(initial), "superseded");

    await command(account, "arm", "b");
    const closed = rejected(b.readFrame({ ...initial, card: 1 }), "cancelled");
    await command(account, "wait", "b");
    await b.close();
    await closed;
    await command(account, "closed", "b");
    checkPng(await a.readFrame({ ...edited, card: 1 }));

    const rid = account.rid;
    const directory = await invoke<number>("begin_team_directory_load", {
      rid,
    });
    check(
      await invoke<boolean>("store_team_directory", {
        rid,
        load: directory,
        teams: [
          {
            id: cardFrameTeam,
            name: "card-frames",
            displayName: "Card frames",
            preferenceRank: null,
          },
        ],
        preferences: sidebarPreferences(cardFrameOwner, []),
      }),
      "Could not store joined team fixture",
    );
    const load = await invoke<number | null>("begin_sidebar_load", {
      rid,
      teamId: cardFrameTeam,
    });
    check(load !== null, "No sidebar ticket for the fixture team");
    check(
      await invoke<boolean>("store_team_sidebar", {
        rid: account.rid,
        load,
        data: signedSidebar,
      }),
      "Could not store private channel fixture",
    );
    await command(account, "arm", "b");
    const inaccessible = rejected(a.readFrame(edited), "unavailable");
    await command(account, "wait", "b");
    const left = await account.changeOwnMembership(
      { kind: "channel", id: cardFrameTarget.channelId, teamId: cardFrameTeam },
      "leave",
    );
    check(
      left.kind === "applied" && !("local" in left),
      "Signed private channel departure not stored",
    );
    await command(account, "release", "b");
    await inaccessible;
    await command(account, "closed", "b");
    await rejected(a.readFrame(edited), "unavailable");
    const reopened = await account.openCardImageView(cardFrameTarget);
    await rejected(reopened.readFrame(edited), "unavailable");
    await Promise.all([a.close(), reopened.close()]);

    const retiring = await account.openCardImageView(cardFrameRetiringTarget);
    const surviving = await peer.openCardImageView(cardFrameRetiringTarget);
    await command(account, "arm", "b");
    // The native retirement may reach the read callback before the JS sign-out reply.
    const retired = rejected(retiring.readFrame(edited), "cancelled", "closed");
    await command(account, "wait", "b");
    const warming = await account.openCardImageView(cardFrameRetiringTarget);
    await command(account, "arm", "post");
    const retiredPost = rejected(
      warming.readFrame(edited),
      "cancelled",
      "closed",
    );
    const before = await command(account, "wait", "post");
    check(
      before.posts === 8 &&
        before.files.a === 5 &&
        before.files.b === 8 &&
        before.files.u === 1 &&
        before.files.w === 1 &&
        before.files.m === 1,
      `Wrong exact post/image totals: ${JSON.stringify(before)}`,
    );
    checkPng(await surviving.readFrame(initial));
    check(
      (await account.signOutOnDevice()) === "removed",
      "Account did not retire",
    );
    await Promise.all([retired, retiredPost]);
    await command(peer, "owner-post-closed");
    await rejected(retiring.readFrame(edited), "cancelled");
    await rejected(
      account.openCardImageView(cardFrameRetiringTarget),
      "cancelled",
    );
    checkPng(await surviving.readFrame(initial));
    const remaining = await command(peer);
    check(
      remaining.posts === 1 && remaining.files.a === 2,
      "Peer account lost its independent observation",
    );
    await surviving.close();

    const view = await invoke<number>("open_card_image_view", {
      rid: peer.rid,
      target: cardFrameRetiringTarget,
    });
    const grant = (card = initial.card) =>
      invoke<string>("grant_image_source", {
        rid: peer.rid,
        source: { kind: "card", view, ...initial, card },
      });
    const [path, unrequested] = await Promise.all([grant(), grant()]);
    const origin =
      import.meta.env.UMMKA_PLATFORM === "android"
        ? "http://ummka-image.localhost"
        : "ummka-image://localhost";
    try {
      if (import.meta.env.UMMKA_PLATFORM === "android") {
        await command(peer, "arm", "post");
        const stalled = await grant();
        const image = new Image();
        image.src = `${origin}/${stalled}`;
        const decoded = image.decode().then(
          () => true,
          () => false,
        );
        try {
          await command(peer, "wait", "post");
        } finally {
          await invoke("revoke_image_source", { path: stalled });
        }
        check(!(await decoded), "Revoked card grant produced an image");
        // No reader remains to poll the shared timeout. The next grant must retry.
        await command(peer, "closed", "post");
      }
      checkPng(await readGrantFrame(`${origin}/${path}`));
      for (const card of [1, 5]) {
        const raster = await grant(card);
        try {
          const frame = await readGrantFrame(`${origin}/${raster}`);
          if (card === 1) checkJpeg(frame);
          else {
            check(
              frame.format === "image/webp" &&
                frame.sourceWidth === 24 &&
                frame.sourceHeight === 48 &&
                frame.width === 24 &&
                frame.height === 48,
              "Wrong animated card format or oriented bounds",
            );
            sample(frame, 0, 0, [0, 0, 0, 0]);
            sample(frame, 16, 13, [223, 31, 45, 255], 2);
            sample(frame, 8, 29, [10, 221, 70, 180], 2);
          }
        } finally {
          await invoke("revoke_image_source", { path: raster });
        }
      }
      await command(peer, "replace-card-file");
      try {
        // Use the ordinary image mode after the CORS pixel read. WebKit may
        // still reuse the first decoded image; Android requests it again.
        const repeat = new Image();
        repeat.src = `${origin}/${path}`;
        const reused = await repeat.decode().then(
          () => true,
          () => false,
        );
        if (reused) {
          check(
            repeat.naturalWidth === 4 && repeat.naturalHeight === 2,
            "Reused card URL changed image",
          );
        }
        const retained = await invoke<PictureResult>("image_source_result", {
          path,
        });
        check(
          retained.status === 200 &&
            retained.picture.sourceWidth === 4 &&
            retained.picture.sourceHeight === 2,
          "Refetch replaced the metadata of a decoded card",
        );
        const retry = new Image();
        const fresh = await grant();
        try {
          retry.src = `${origin}/${fresh}`;
          await retry.decode();
          const replacement = await invoke<PictureResult>(
            "image_source_result",
            { path: fresh },
          );
          check(
            replacement.picture.sourceWidth === 24 &&
              replacement.picture.format === 2,
            "A fresh card URL did not load the changed source",
          );
        } finally {
          await invoke("revoke_image_source", { path: fresh });
        }
      } finally {
        await command(peer, "restore-card-file");
      }
      await invoke("close_card_image_view", { rid: peer.rid, view });
      const stale = new Image();
      stale.src = `${origin}/${unrequested}`;
      check(
        !(await stale.decode().then(
          () => true,
          () => false,
        )),
        "Closed card view served a fresh request",
      );
    } finally {
      await Promise.all(
        [path, unrequested].map((path) =>
          invoke("revoke_image_source", { path }),
        ),
      );
    }
  } finally {
    await Promise.all([account.close(), peer.close(), unsigned.close()]);
  }
}
