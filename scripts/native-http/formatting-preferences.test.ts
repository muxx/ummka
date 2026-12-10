import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import {
  formattingOwner,
  formattingPeer,
  formattingWrites,
} from "../webview-check/formatting-fixture.ts";
import { formattingPreferencesFixture } from "./formatting-preferences.ts";

test("the history catalog can read signed formatting preferences without changing the three editor writes", async (t) => {
  const respond = formattingPreferencesFixture();
  const server = createServer(async (req, res) => {
    try {
      assert(
        await respond(req, res, new URL(req.url ?? "/", "http://localhost")),
      );
    } catch (error) {
      res.writeHead(400).end(String(error));
    }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((done) => server.close(() => done())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const step = (phase: string) =>
    fetch(`${base}/api/v4/system/ping?step=formatting-${phase}`);
  const preferences = (
    owner: boolean,
    update?: (typeof formattingWrites)[number],
  ) => {
    const account = owner ? formattingOwner : formattingPeer;
    return fetch(`${base}${account.path}/api/v4/users/me/preferences`, {
      headers: {
        Authorization: owner
          ? "Bearer fixture-browser-action"
          : "Bearer fixture-command-suggestions-peer",
      },
      method: update ? "PUT" : "GET",
      body: update
        ? JSON.stringify([
            {
              user_id: account.id,
              category: "advanced_text_editor",
              name: update[0],
              value: String(update[1]),
            },
          ])
        : undefined,
    });
  };
  assert.equal((await step("begin")).status, 204);
  for (const owner of [true, true, false, true])
    assert.equal((await preferences(owner)).status, 200);
  assert.equal((await step("offline")).status, 400);
  for (const write of formattingWrites)
    assert.equal((await preferences(true, write)).status, 200);
  assert.equal((await step("offline")).status, 204);
});
