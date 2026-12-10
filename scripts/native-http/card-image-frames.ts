import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  cardFrameOwner,
  cardFrameRetiringTarget,
  cardFrameTarget,
} from "../webview-check/card-image-fixture.ts";

// Its separate default image has the same translucent pixels as thumbnail.png.
const png = readFileSync(
  new URL("./fixtures/attachment-images/apng-alpha.png", import.meta.url),
);
const jpeg = readFileSync(
  new URL("./fixtures/attachment-images/card-oriented.jpg", import.meta.url),
);
const webp = readFileSync(
  new URL(
    "../../src-tauri/src/rest/card_image_sources/raster/fixtures/orientation-6.webp",
    import.meta.url,
  ),
);
const animated = readFileSync(
  new URL(
    "../../src-tauri/src/rest/card_image_sources/raster/fixtures/offset-6.webp",
    import.meta.url,
  ),
);
// A valid one-pixel, 24-bit BMP outside both card decoder allowlists.
const bmp = Buffer.from(
  "424d3a0000000000000036000000280000000100000001000000010018000000000004000000000000000000000000000000000000000080ff00",
  "hex",
);
const files = new Map([
  // The decoder, not the HTTP response MIME, identifies the extensionless PNG.
  ["a", { type: "image/jpeg", bytes: png }],
  ["b", { type: "image/jpeg", bytes: jpeg }],
  ["w", { type: "image/webp", bytes: webp }],
  ["v", { type: "image/webp", bytes: animated }],
  ["u", { type: "image/bmp", bytes: bmp }],
]);
type Hold = {
  failPost: boolean;
  reply?: () => void;
  arrived: Promise<void>;
  arrive: () => void;
  closed: Promise<void>;
  close: () => void;
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export function cardImageFrames(back: () => Promise<void>) {
  const routes = new Map(
    ["card-frames", "card-frames-peer"].map((name) => [
      name,
      {
        version: 41,
        left: false,
        replaced: false,
        holds: new Map<string, Hold>(),
        posts: 0,
        files: {} as Record<string, number>,
      },
    ]),
  );
  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "https://localhost");
    const [, name, api, version, collection, id] = url.pathname.split("/");
    const state = routes.get(name);
    if (!state || api !== "api" || version !== "v4") return false;
    assert.equal(req.headers.authorization, `Bearer fixture-${name}`);
    assert.equal(req.headers.cookie, undefined);
    function json(value: object, status = 200) {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    }
    function deferReply(slot: string, reply: () => void) {
      const hold = state?.holds.get(slot);
      if (!hold || hold.reply) {
        reply();
        return;
      }
      hold.reply = reply;
      res.once("close", hold.close);
      hold.arrive();
    }
    if (collection === "system" && id === "ping") {
      const action = url.searchParams.get("action");
      const slot = url.searchParams.get("slot") ?? "";
      if (action === "viewer-back") {
        assert.equal(name, "card-frames-peer");
        await back();
        res.writeHead(204).end();
        return true;
      }
      if (action === "replace-card-file") state.replaced = true;
      if (action === "restore-card-file") state.replaced = false;
      if (action === "edit") state.version++;
      if (action === "arm" || action === "arm-failing-post") {
        assert((slot === "post" || files.has(slot)) && !state.holds.has(slot));
        const arrived = deferred();
        const closed = deferred();
        state.holds.set(slot, {
          failPost: action === "arm-failing-post",
          arrived: arrived.promise,
          arrive: arrived.resolve,
          closed: closed.promise,
          close: closed.resolve,
        });
      }
      if (action === "wait" || action === "release" || action === "closed") {
        const hold = state.holds.get(slot);
        assert(hold);
        await hold.arrived;
        if (action === "release") hold.reply?.();
        if (action === "closed") {
          await hold.closed;
          state.holds.delete(slot);
        }
      }
      if (action === "owner-post-closed") {
        assert.equal(name, "card-frames-peer");
        const owner = routes.get("card-frames");
        const hold = owner?.holds.get("post");
        assert(hold);
        await hold.closed;
        owner?.holds.delete("post");
      }
      json({ posts: state.posts, files: state.files });
      return true;
    }
    if (
      req.method === "DELETE" &&
      url.pathname ===
        `/${name}/api/v4/channels/${cardFrameTarget.channelId}/members/${cardFrameOwner}`
    ) {
      state.left = true;
      json({ status: "OK" });
      return true;
    }
    if (collection === "config" && id === "client") {
      assert.equal(req.method, "GET");
      assert.equal(url.search, "?format=old");
      json({ EnableMobileFileDownload: "true" });
      return true;
    }
    assert.equal(req.method, "GET");
    assert.equal(url.search, "");
    if (collection === "posts") {
      state.posts++;
      if (state.holds.get("post")?.failPost) {
        deferReply("post", () => json({}, 503));
        return true;
      }
      const target =
        id === cardFrameTarget.postId
          ? cardFrameTarget
          : cardFrameRetiringTarget;
      assert.equal(id, target.postId);
      if (state.left && target === cardFrameTarget) {
        json({}, 403);
        return true;
      }
      function image(slot: string) {
        return `https://${req.headers.host}/${name}/api/v4/files/${slot.repeat(26)}`;
      }
      const flip = state.version > 41;
      deferReply("post", () =>
        json({
          id,
          channel_id: target.channelId,
          user_id: cardFrameOwner,
          root_id: "",
          create_at: 40,
          delete_at: 0,
          edit_at: 0,
          update_at: state.version,
          type: "",
          message: "Release image report",
          hashtags: "",
          is_pinned: false,
          props: {
            attachments: [
              {
                image_url: image(flip ? "b" : "a"),
                thumb_url: image("b"),
                ...(name === "card-frames-peer" && {
                  author_icon: image("a"),
                  footer_icon: image("a"),
                  author_name: "Release fixture",
                  footer: "Fixture read",
                }),
              },
              { image_url: image(flip ? "a" : "b") },
              { image_url: image("u") },
              { image_url: image("m") },
              { image_url: image("w") },
              { image_url: image("v") },
            ],
          },
          metadata: { embeds: [{ type: "message_attachment" }] },
        }),
      );
      return true;
    }
    assert.equal(collection, "files");
    const slot = id[0];
    assert.equal(id, slot.repeat(26));
    state.files[slot] = (state.files[slot] ?? 0) + 1;
    const file = files.get(state.replaced && slot === "a" ? "b" : slot);
    if (!file) {
      assert.equal(slot, "m");
      json({}, 404);
      return true;
    }
    res.writeHead(200, {
      "Content-Type": file.type,
      "Content-Length": file.bytes.length,
    });
    res.flushHeaders();
    deferReply(slot, () => res.end(file.bytes));
    return true;
  };
}
