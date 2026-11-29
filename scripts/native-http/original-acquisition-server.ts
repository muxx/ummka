import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";

function gate() {
  let done!: () => void;
  const promise = new Promise<void>((resolve) => {
    done = resolve;
  });
  return { done, promise };
}
const known = "k".repeat(26);
const total = 2 * 1024 * 1024 + 9;

export function originalAcquisitionServer() {
  const bytes = Buffer.alloc(total);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  const files: string[] = [];
  const closed = new Set<string>();
  const policy: string[] = [];
  const events = new Map<string, ReturnType<typeof gate>>();
  function event(name: string) {
    const existing = events.get(name);
    if (existing) return existing;
    const created = gate();
    events.set(name, created);
    return created;
  }
  let ended = false;
  let active = false,
    denyNext = false;
  return {
    async respond(req: IncomingMessage, res: ServerResponse) {
      const url = new URL(req.url ?? "/", "https://fixture");
      const target =
        /^\/(original-acquisition(?:-peer)?)\/api\/v4\/(.*)$/u.exec(
          url.pathname,
        );
      if (!target) return false;
      const [, site, path] = target;
      const own = site === "original-acquisition";
      const phase = url.searchParams.get("original-check");
      assert.equal(req.method, "GET");
      assert.equal(req.headers.authorization, `Bearer fixture-${site}`);
      assert.equal(req.headers.cookie, undefined);
      if (path === "system/ping" && phase) {
        assert(own);
        if (phase === "start") active = true;
        else if (phase === "finish") {
          active = false;
          ended = true;
        } else if (phase === "deny-mobile") denyNext = true;
        else if (
          phase === "release-known" ||
          phase === "release-unknown" ||
          phase === "release-observed"
        )
          event(phase).done();
        else await event(phase).promise;
        res.end("{}");
        return true;
      }
      if (ended && (path.startsWith("files/") || path === "config/client")) {
        files.push("late");
        req.destroy();
        return true;
      }
      if (!active || (path !== "config/client" && !path.startsWith("files/")))
        return false;
      if (path === "config/client") {
        assert.equal(url.search, "?format=old");
        policy.push(own ? "primary" : "peer");
        res.end(
          JSON.stringify({ EnableMobileFileDownload: String(!denyNext) }),
        );
        denyNext = false;
        return true;
      }
      const id = path.slice("files/".length);
      files.push((own ? "prefix/" : "root/") + id);
      if ((!own && id === known) || id === "f".repeat(26)) {
        res.writeHead(403, {
          "content-type": "application/json",
          "first-inaccessible-file-time": "1",
        });
        res.end(
          JSON.stringify({
            id: "fixture.original.permissions",
            message: "Unavailable",
            status_code: 403,
          }),
        );
        return true;
      }
      if (id === known || id === "v".repeat(26)) {
        res.writeHead(200, { "content-length": String(bytes.length) });
        res.write(bytes.subarray(0, 65536));
        await event(id === known ? "release-known" : "release-observed")
          .promise;
        res.end(bytes.subarray(65536));
        return true;
      }
      if (id === "u".repeat(26)) {
        res.writeHead(200);
        res.write("1234");
        await event("release-unknown").promise;
        res.end("5678");
        return true;
      }
      if (id === "z".repeat(26)) {
        res.writeHead(200, { "content-length": "0" });
        res.end();
        return true;
      }
      if (id === "t".repeat(26)) {
        res.writeHead(200, { "content-length": "100" });
        res.write("short", () => res.destroy());
        return true;
      }
      if (["c", "y"].includes(id[0]) && closed.has(id)) {
        res.end("retry");
        return true;
      }
      assert(
        ["s", "c", "o", "r", "y"].some((letter) => id === letter.repeat(26)),
      );
      res.once("close", () => {
        closed.add(id);
        event("closed-" + id[0]).done();
      });
      event("started-" + id[0]).done();
      if (id[0] !== "s") {
        res.writeHead(200, { "content-length": "99999" });
        res.write(Buffer.alloc(4096));
      }
      return true;
    },
    verify(platform: "macos" | "android") {
      assert(ended && !active);
      assert.deepEqual(
        policy,
        platform === "android"
          ? [...Array<string>(13).fill("primary"), "peer", "peer"]
          : [],
      );
      assert.deepEqual(
        [...closed].sort(),
        ["c", "o", "r", "s", "y"].map((s) => s.repeat(26)),
      );
      assert.deepEqual(
        files,
        [
          "prefix/v",
          "prefix/y",
          "prefix/y",
          "prefix/k",
          "prefix/u",
          "prefix/z",
          "prefix/s",
          "prefix/c",
          "prefix/c",
          "prefix/o",
          "prefix/f",
          "prefix/t",
          "root/k",
          "root/r",
        ].map((entry) => {
          const [scope, letter] = entry.split("/");
          return `${scope}/${letter.repeat(26)}`;
        }),
      );
    },
  };
}
