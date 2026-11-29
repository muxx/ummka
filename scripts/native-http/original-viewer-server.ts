import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";

const id = "CacheRestart01234567890123";
const policy = "config/client?format=old",
  bytes = `files/${id}`,
  info = `${bytes}/info`;
const origin = "/viewer/api/v4/";
const mime = "application/x-ummka-viewer-check";
const thumbnail = `${bytes}/thumbnail`;
const preview = `${bytes}/preview`;
const derivatives = {
  [thumbnail]:
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMIWFABAAKsAWkDqzmuAAAAAElFTkSuQmCC",
  [preview]:
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGOwqTgBRAwQCgAnbgXx/DpSjgAAAABJRU5ErkJggg==",
};

function barrier() {
  let notify!: () => void;
  const ready = new Promise<void>((resolve) => {
    notify = resolve;
  });
  return { ready, notify };
}

export function originalViewerServer() {
  const requests: string[] = [];
  const otherRequests: string[] = [];
  const otherOrigin = "/viewer-other/api/v4/";
  const blocked = new Map(
    ["policy", "metadata", "owner"].map((phase) => [
      phase,
      { started: barrier(), closed: barrier() },
    ]),
  );
  let policies = 0,
    descriptions = 0;
  function hold(phase: string, res: ServerResponse) {
    const gates = blocked.get(phase);
    assert(gates);
    res.once("close", gates.closed.notify);
    gates.started.notify();
  }
  return {
    async respond(req: IncomingMessage, res: ServerResponse) {
      const other = req.url?.startsWith(otherOrigin) === true;
      if (!req.url || (!other && !req.url.startsWith(origin))) return false;
      assert.equal(req.method, "GET");
      assert.equal(
        req.headers.authorization,
        "Bearer fixture-restart-original",
      );
      const path = req.url.slice(other ? otherOrigin.length : origin.length);
      if (path.startsWith("system/ping?viewer=")) {
        const [phase, event] = path
          .slice("system/ping?viewer=".length)
          .split("-");
        const gates = blocked.get(phase);
        assert(gates && (event === "started" || event === "closed"));
        await gates[event].ready;
        res.end("{}");
        return true;
      }
      (other ? otherRequests : requests).push(path);
      if (path === policy) {
        if (!other) policies++;
        if (!other && policies === 7) hold("policy", res);
        else if (!other && policies === 9) hold("owner", res);
        else {
          res.setHeader("Content-Type", "application/json");
          res.end(
            JSON.stringify({
              EnableMobileFileDownload: String(policies !== 2),
            }),
          );
        }
      } else if (path === info) {
        if (!other) descriptions++;
        if (!other && descriptions === 5) hold("metadata", res);
        else if (!other && (descriptions === 2 || descriptions === 3)) {
          const retained = descriptions === 2;
          res.writeHead(
            403,
            retained
              ? {
                  "content-type": "application/json",
                  "first-inaccessible-file-time": "1",
                }
              : { "content-type": "application/json" },
          );
          res.end(
            JSON.stringify({
              id: retained
                ? "api.file.get_info.permissions"
                : "api.file.get_file.abac_denied.app_error",
              message: "Access denied",
              status_code: 403,
            }),
          );
        } else {
          res.setHeader("Content-Type", "application/json");
          res.end(
            JSON.stringify({
              id,
              post_id: "p".repeat(26),
              channel_id: "c".repeat(26),
              name: other ? "Other account original.bin" : "Receiver check.bin",
              mime_type:
                !other && descriptions === 4
                  ? "application/x-ummka-no-viewer"
                  : mime,
            }),
          );
        }
      } else if (!other && (path === thumbnail || path === preview)) {
        res.setHeader("Content-Type", "image/png");
        res.end(Buffer.from(derivatives[path], "base64"));
      } else if (path === bytes) {
        const body = Buffer.alloc(2 * 1024 * 1024 + 9);
        for (let i = 0; i < body.length; i++) body[i] = i % 251;
        res.end(body);
      } else throw Error("Unexpected viewer fixture request");
      return true;
    },
    verify(platform: "macos" | "android") {
      assert.deepEqual(
        otherRequests,
        platform === "android" ? [policy, bytes, policy, info] : [],
      );

      assert.deepEqual(
        requests,
        platform === "android"
          ? [
              thumbnail,
              preview,
              policy,
              bytes,
              policy,
              policy,
              info,
              policy,
              info,
              policy,
              info,
              policy,
              info,
              policy,
              policy,
              info,
              policy,
              policy,
              info,
              policy,
              info,
              policy,
              bytes,
              policy,
              info,
              policy,
              bytes,
            ]
          : [],
      );
      if (platform === "android")
        console.log(
          "Android viewer verified an original-only cache miss with both image variants already cached.",
        );
    },
  };
}
