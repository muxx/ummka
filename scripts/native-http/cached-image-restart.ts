import assert from "node:assert/strict";
import https from "node:https";

// Three distinct, valid PNGs for the same File ID, including Mattermost's image/jpeg header.
const pngs = {
  original:
    "iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEElEQVR4nGPQSFkARww4OQAMzg4R9eWVQAAAAABJRU5ErkJggg==",
  thumbnail:
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMIWFABAAKsAWkDqzmuAAAAAElFTkSuQmCC",
  preview:
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGOwqTgBRAwQCgAnbgXx/DpSjgAAAABJRU5ErkJggg==",
};
export function cachedImageRestart(trusted: https.ServerOptions) {
  const calls: string[] = [];
  const file = "/image-restart/api/v4/files/CacheRestart01234567890123";
  const server = https.createServer(trusted, (req, res) => {
    assert.equal(req.method, "GET");
    assert.equal(req.headers.authorization, "Bearer fixture-cached-images");
    assert.equal(req.headers.cookie, undefined);
    if (req.url === "/image-restart/api/v4/config/client?format=old") {
      calls.push("policy");
      res.setHeader("Content-Type", "application/json");
      res.end('{"EnableMobileFileDownload":"true"}');
      return;
    }
    const kind =
      req.url === file ? "original" : req.url?.slice(file.length + 1);
    assert(kind === "original" || kind === "thumbnail" || kind === "preview");
    assert.equal(req.url, kind === "original" ? file : `${file}/${kind}`);
    calls.push(kind);
    res.setHeader(
      "Content-Type",
      kind === "original" ? "image/png" : "image/jpeg",
    );
    if (kind === "preview") {
      // Stop accepting new sockets before completing the last response of the online process.
      res.setHeader("Connection", "close");
      server.close();
    }
    res.end(Buffer.from(pngs[kind], "base64"));
  });
  return {
    server,
    verify(android: boolean) {
      assert(!server.listening);
      assert.deepEqual(calls, [
        ...(android ? ["policy"] : []),
        "original",
        "thumbnail",
        "preview",
      ]);
    },
  };
}
