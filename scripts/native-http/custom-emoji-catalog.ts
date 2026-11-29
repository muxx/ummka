import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  emojiCatalogIds,
  emojiCatalogPng,
} from "./emoji-catalog-fixture-data.ts";

const prefix = "/team/chat/api/v4";
const root = "/api/v4";
const catalog = `${prefix}/emoji`;
const heldImage = emojiCatalogIds.held;
const wave = emojiCatalogIds.wave;
const creator = "Abc01234567890123456789012";

function emoji(id: string, name: string) {
  return {
    id,
    name,
    creator_id: creator,
    create_at: 1,
    update_at: 1,
    delete_at: 0,
  };
}

function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export function customEmojiCatalogFixture() {
  const commands: string[] = [];
  const requests: string[] = [];
  const shared = gate<ServerResponse>();
  const retirement = gate<void>();
  const retired = gate<void>();
  const searching = gate<void>();
  const searchCancelled = gate<void>();

  function signed(
    req: IncomingMessage,
    scope: "root" | "prefixed",
    method: string,
  ) {
    assert.equal(req.method, method);
    assert.equal(req.headers.authorization, `Bearer fixture-${scope}-session`);
    assert.equal(req.headers.cookie, undefined);
  }

  function json(res: ServerResponse, value: unknown, status = 200) {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(value));
  }

  return {
    async respond(req: IncomingMessage, res: ServerResponse) {
      const url = new URL(req.url ?? "/", "https://fixture");
      const command = url.searchParams.get("emoji-catalog-check");
      if (url.pathname === `${prefix}/system/ping` && command) {
        signed(req, "prefixed", "GET");
        commands.push(command);
        if (command === "release-shared") {
          const response = await shared.promise;
          assert(!response.destroyed && !response.writableEnded);
          const bytes = Buffer.from(emojiCatalogPng.prefix, "base64");
          response.end(bytes.subarray(8));
        } else if (command === "started-shared") await shared.promise;
        else if (command === "started-retirement") await retirement.promise;
        else if (command === "closed-retirement") await retired.promise;
        else if (command === "started-search") await searching.promise;
        else if (command === "closed-search") await searchCancelled.promise;
        else assert.fail(`Unexpected emoji fixture command ${command}`);
        json(res, {});
        return true;
      }
      if (url.pathname === catalog) {
        signed(req, "prefixed", "GET");
        const page = url.searchParams.get("page");
        assert.deepEqual(Object.fromEntries(url.searchParams), {
          page,
          per_page: "1",
          sort: "name",
        });
        requests.push(`page:${page}`);
        if (page === "0")
          json(res, [emoji(emojiCatalogIds.moon, "fixture_moon")]);
        else if (page === "1") json(res, [emoji(wave, "fixture_wave")]);
        else if (page === "2") json(res, []);
        else assert.fail(`Unexpected emoji page ${page}`);
        return true;
      }
      if (url.pathname === `${catalog}/search`) {
        signed(req, "prefixed", "POST");
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString());
        assert.deepEqual(body, { term: body.term, prefix_only: false });
        requests.push(`search:${body.term}`);
        if (body.term === "wav") json(res, [emoji(wave, "fixture_wave")]);
        else if (body.term === "absent") json(res, []);
        else if (body.term === "restricted" || body.term === "disabled") {
          json(
            res,
            {
              id:
                body.term === "disabled"
                  ? "api.emoji.disabled.app_error"
                  : "fixture.emoji.restricted",
              message: "Unavailable",
              status_code: 403,
            },
            403,
          );
        } else if (body.term === "cancel") {
          res.once("close", () => searchCancelled.resolve());
          searching.resolve();
        } else assert.fail(`Unexpected emoji search ${body.term}`);
        return true;
      }
      const rootImage = url.pathname === `${root}/emoji/${wave}/image`;
      const prefixImage = url.pathname === `${catalog}/${wave}/image`;
      const retireImage = url.pathname === `${catalog}/${heldImage}/image`;
      if (!rootImage && !prefixImage && !retireImage) return false;
      signed(req, rootImage ? "root" : "prefixed", "GET");
      requests.push(
        rootImage
          ? "image:root"
          : prefixImage
            ? "image:prefix"
            : "image:retirement",
      );
      const bytes = Buffer.from(
        rootImage ? emojiCatalogPng.root : emojiCatalogPng.prefix,
        "base64",
      );
      res.writeHead(200, {
        "content-type": "image/png",
        "content-length": bytes.length,
      });
      if (rootImage) res.end(bytes);
      else {
        res.write(bytes.subarray(0, 8));
        if (prefixImage) shared.resolve(res);
        else {
          res.once("close", () => retired.resolve());
          retirement.resolve();
        }
      }
      return true;
    },
    verify() {
      assert.deepEqual(commands, [
        "started-shared",
        "release-shared",
        "started-search",
        "closed-search",
        "started-retirement",
        "closed-retirement",
      ]);
      assert.deepEqual(requests, [
        "page:0",
        "page:1",
        "page:2",
        "search:wav",
        "search:absent",
        "search:restricted",
        "search:disabled",
        "image:prefix",
        "image:root",
        "search:cancel",
        "image:retirement",
      ]);
    },
  };
}
