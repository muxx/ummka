import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import https from "node:https";

const names: Record<string, string> = {
  f: "thumbnail.png",
  t: "tall.png",
  w: "wide.png",
  b: "large.png",
  e: "boundary.png",
  x: "thumbnail.png",
};
export function attachmentImages(trusted: https.ServerOptions) {
  const visits: string[] = [];
  const held = new Map<string, Promise<void>>();
  const arrive = new Map<string, () => void>();
  for (const owner of ["pixels", "pixel-logout"]) {
    held.set(owner, new Promise((done) => arrive.set(owner, done)));
  }
  const server = https.createServer(trusted, (req, res) => {
    const match =
      /^\/(pixels|pixel-logout|pixel-peer)\/api\/v4\/(?:files\/([a-z])\2{25}\/(thumbnail|preview)|(system\/ping))$/.exec(
        req.url ?? "",
      );
    assert(match, "unexpected attachment image request");
    const [, scope, id, variant, control] = match;
    assert.equal(req.method, "GET");
    assert.equal(req.headers.authorization, `Bearer fixture-${scope}`);
    if (control) {
      const pending = held.get(scope);
      assert(pending);
      void pending.then(() =>
        res
          .writeHead(200, { "Content-Type": "application/json" })
          .end('{"status":"OK"}'),
      );
      return;
    }
    visits.push(`${scope}/${id}/${variant}`);
    if (id === "h") {
      assert(arrive.has(scope));
      res.writeHead(200, { "Content-Type": "image/jpeg" });
      res.write("incomplete");
      arrive.get(scope)?.();
      return;
    }
    if (id === "d") {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: "fixture.image.denied",
          message: "This preview is unavailable",
          status_code: 403,
        }),
      );
      return;
    }
    if (id === "g") {
      res.end(Buffer.from("R0lGODlhAQABAAAAACwAAAAAAQABAAA=", "base64"));
      return;
    }
    const name =
      id === "f" && variant === "preview" ? "preview.jpg" : names[id];
    assert(name);
    let data = readFileSync(
      new URL(`./fixtures/attachment-images/${name}`, import.meta.url),
    );
    if (id === "x") data = data.subarray(0, 24);
    res.setHeader("Content-Type", "image/jpeg");
    if (name === "preview.jpg") {
      res.setHeader("Connection", "close");
      server.close();
    }
    res.end(data);
  });
  return {
    server,
    verify() {
      assert(
        !server.listening,
        "the image fixture was stopped before cold reads",
      );
      assert.deepEqual(visits.sort(), [
        "pixel-logout/h/thumbnail",
        "pixels/b/thumbnail",
        "pixels/d/preview",
        "pixels/d/preview",
        "pixels/e/thumbnail",
        "pixels/f/preview",
        "pixels/f/thumbnail",
        "pixels/g/thumbnail",
        "pixels/h/thumbnail",
        "pixels/t/thumbnail",
        "pixels/w/thumbnail",
        "pixels/x/thumbnail",
      ]);
      console.log(
        "Verified signed attachment pixels, exact representation requests and cold cache use with the image server stopped.",
      );
    },
  };
}
