import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { arrayBuffer } from "node:stream/consumers";
import { imageSize } from "image-size";
import { PNG } from "pngjs";

export const composerFileIds = {
  "composer-gallery": "uploadgallery".padEnd(26, "0"),
  "composer-video": "uploadvideo".padEnd(26, "0"),
  "composer-camera": "uploadcamera".padEnd(26, "0"),
  "composer-paste": "uploadclipboard".padEnd(26, "0"),
  "composer-slow": "uploadslow".padEnd(26, "0"),
  "composer-ready": "uploadready".padEnd(26, "0"),
  "composer-held": "uploadheld".padEnd(26, "0"),
  "composer-reply": "uploadreply".padEnd(26, "0"),
};
const town = "c".repeat(26);
const member = "f".repeat(26);

export function composerFilePickerFixture(
  signal: (name: string, step: "received" | "closed") => void,
  android: () => boolean,
) {
  const mediaBytes = new Map<string, { bytes: Buffer; type: string }>();
  const attempts = new Map<string, number>();
  const requestIds = new Set<string>();
  return async (req: IncomingMessage, res: ServerResponse, url: URL) => {
    const pixels = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DA8J8BAAf/Af8Bf4mnAAAAAElFTkSuQmCC",
      "base64",
    );
    if (
      url.pathname ===
      `/browser-action-check/api/v4/files/${composerFileIds["composer-held"]}/thumbnail`
    ) {
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, "Bearer fixture-browser-action");
      res.writeHead(200, {
        "Content-Type": "image/png",
        "Content-Length": pixels.length,
      });
      res.write(pixels.subarray(0, 8));
      res.once("close", () => signal("composer-held-thumbnail", "closed"));
      signal("composer-held-thumbnail", "received");
      return "composer-held-thumbnail";
    }
    for (const media of ["composer-gallery", "composer-camera"] as const) {
      if (
        url.pathname !==
        `/browser-action-check/api/v4/files/${composerFileIds[media]}/thumbnail`
      )
        continue;
      const image = mediaBytes.get(media);
      assert(image);
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, "Bearer fixture-browser-action");
      res.writeHead(200, { "Content-Type": image.type }).end(image.bytes);
      return media + "-thumbnail";
    }
    const pasted = `/browser-action-check/api/v4/files/${composerFileIds["composer-paste"]}/thumbnail`;
    if (url.pathname === pasted) {
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, "Bearer fixture-browser-action");
      res.writeHead(200, { "Content-Type": "image/png" }).end(pixels);
      return "composer-paste-thumbnail";
    }
    const ready = `/browser-action-check/api/v4/files/${composerFileIds["composer-ready"]}`;
    if (url.pathname === `${ready}/info`) {
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, "Bearer fixture-browser-action");
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          id: composerFileIds["composer-ready"],
          user_id: member,
          channel_id: town,
          post_id: "",
          name: "composer-ready.png",
          mime_type: "image/png",
          extension: "png",
          size: pixels.length,
          width: 2,
          height: 1,
          has_preview_image: true,
        }),
      );
      return "composer-ready-info";
    }
    if (
      url.pathname === `${ready}/thumbnail` ||
      url.pathname === `${ready}/preview`
    ) {
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, "Bearer fixture-browser-action");
      res.writeHead(200, { "Content-Type": "image/png" }).end(pixels);
      return url.pathname.endsWith("/preview")
        ? "composer-ready-preview"
        : "composer-ready-thumbnail";
    }
    if (url.pathname !== "/browser-action-check/api/v4/files") return;
    assert.equal(req.method, "POST");
    assert.equal(url.search, "");
    assert.equal(req.headers.authorization, "Bearer fixture-browser-action");
    assert.equal(req.headers.cookie, undefined);
    const form = await new Response(await arrayBuffer(req), {
      headers: { "Content-Type": req.headers["content-type"] ?? "" },
    }).formData();
    assert.deepEqual([...form.keys()], ["channel_id", "client_ids", "files"]);
    assert.equal(form.get("channel_id"), town);
    const file = form.get("files");
    assert(file instanceof File);
    const name = file.name.startsWith("composer-")
      ? file.name.slice(0, -4)
      : !android()
        ? "composer-paste"
        : /\.jpe?g$/iu.test(file.name)
          ? "composer-camera"
          : /\.mp4$/iu.test(file.name)
            ? "composer-video"
            : "composer-gallery";
    const slot = /^composer-slot([1-8])$/u.exec(name);
    assert(slot || Object.hasOwn(composerFileIds, name));
    const id = slot
      ? ("uploadslot" + slot[1]).padEnd(26, "0")
      : composerFileIds[name as keyof typeof composerFileIds];
    if (name === "composer-gallery" || name === "composer-camera") {
      const bytes = Buffer.from(await file.arrayBuffer());
      if (name === "composer-gallery") {
        const image = PNG.sync.read(bytes);
        assert.equal(image.width, 32);
        assert.equal(image.height, 32);
        assert(image.data.every((byte) => byte === 0));
      } else {
        assert.match(file.name, /^IMG_.*\.jpg$/u);
        const dimensions = imageSize(bytes);
        assert.equal(dimensions.type, "jpg");
        const sides = [dimensions.width, dimensions.height].sort(
          (a, b) => a - b,
        );
        // AOSP Camera's full capture on the pinned emulator, in either orientation.
        assert.deepEqual(sides, [1392, 1856]);
        assert.deepEqual([...bytes.subarray(0, 3)], [255, 216, 255]);
        assert.deepEqual([...bytes.subarray(-2)], [255, 217]);
      }
      mediaBytes.set(name, {
        bytes,
        type: name === "composer-gallery" ? "image/png" : "image/jpeg",
      });
    } else if (name === "composer-video") {
      const expected = await readFile(
        new URL(
          "../../src-tauri/gen/android/app/src/httpCheck/res/raw/ummka_gallery.mp4",
          import.meta.url,
        ),
      );
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), expected);
    } else if (name === "composer-paste") {
      // WebKit can re-encode native PNG data and supplies the filename itself.
      assert.match(file.name, /\.png$/iu);
      const png = Buffer.from(await file.arrayBuffer());
      const decoded = PNG.sync.read(png);
      assert.equal(decoded.width, 2);
      assert.equal(decoded.height, 1);
      assert.deepEqual(
        decoded.data,
        Buffer.from([255, 0, 0, 255, 0, 255, 0, 255]),
      );
    } else if (slot || name === "composer-reply")
      assert.equal(await file.text(), name);
    else if (name === "composer-slow") {
      assert.equal(file.name, "composer-slow.bmp");
      assert.deepEqual(
        Buffer.from(await file.arrayBuffer()),
        Buffer.from(
          "Qk0+AAAAAAAAADYAAAAoAAAAAgAAAAEAAAABABgAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAD/AP8AAAA=",
          "base64",
        ),
      );
    } else {
      assert.equal(file.name, name + ".png");
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), pixels);
    }
    const requestId = form.get("client_ids");
    assert(typeof requestId === "string" && /^[a-f0-9-]{36}$/u.test(requestId));
    assert(!requestIds.has(requestId));
    requestIds.add(requestId);
    const attempt = (attempts.get(name) ?? 0) + 1;
    attempts.set(name, attempt);
    const visit = `${name}-${attempt}`;
    if (
      (name === "composer-reply" && attempt === 1) ||
      (name === "composer-paste" && attempt % 2 === 1)
    ) {
      res.destroy();
    } else if (name === "composer-slow") {
      res.once("close", () => signal(visit, "closed"));
      signal(visit, "received");
    } else {
      res.writeHead(201, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          client_ids: [requestId],
          file_infos: [
            {
              id,
              name: file.name,
              size: file.size,
              user_id: member,
              channel_id: town,
            },
          ],
        }),
      );
    }
    return visit;
  };
}
