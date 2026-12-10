import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json } from "node:stream/consumers";
import {
  formattingOwner,
  formattingPeer,
  formattingWrites,
} from "../webview-check/formatting-fixture.ts";

export function formattingPreferencesFixture() {
  const ownerValues = { ...formattingOwner.initial };
  const progress = { writes: 0, ownerReads: 0, peerReads: 0, probes: 0 };
  const account = "/api/v4/users/me";
  const preferences = `${account}/preferences`;
  let phase: "idle" | "online" | "offline" | "cold" | "complete" = "idle";
  let coldDirectoryPreferences = false;

  return async function respond(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ) {
    const step =
      url.pathname === "/api/v4/system/ping" && url.searchParams.get("step");
    if (
      step &&
      [
        "formatting-begin",
        "formatting-offline",
        "formatting-cold-start",
        "formatting-verified",
      ].includes(step)
    ) {
      assert.equal(request.method, "GET");
      assert.equal(request.headers.authorization, undefined);
      if (step === "formatting-begin") {
        assert.equal(phase, "idle");
        phase = "online";
      } else if (step === "formatting-offline") {
        assert.equal(phase, "online");
        // The workspace and Dock both read the owner's preferences. Each online
        // history catalog can also fetch them as part of its signed team roster.
        assert.ok(progress.ownerReads >= 2);
        assert.equal(progress.peerReads, 1);
        assert.equal(progress.writes, formattingWrites.length);
        assert.equal(progress.probes, 0);
        phase = "offline";
      } else if (step === "formatting-cold-start") {
        assert.equal(phase, "offline");
        assert.equal(progress.probes, 2);
        phase = "cold";
      } else {
        assert.equal(phase, "cold");
        assert.equal(progress.probes, 4);
        phase = "complete";
        console.log(
          "Desktop formatting fixture received exactly three signed writes and four disconnected probes, with no offline preference writes.",
        );
      }
      response.writeHead(204).end();
      return true;
    }
    if (phase === "idle" || phase === "complete") return false;
    const scope = [formattingOwner, formattingPeer].find(({ path }) =>
      url.pathname.startsWith(`${path}/api/v4/`),
    );
    if (!scope) return false;
    const path = url.pathname.slice(scope.path.length);
    const owner = scope === formattingOwner;
    const checkCredential = () => {
      assert.equal(
        request.headers.authorization,
        owner
          ? "Bearer fixture-browser-action"
          : "Bearer fixture-command-suggestions-peer",
      );
      assert.equal(request.headers.cookie, undefined);
    };
    if (phase === "offline" || phase === "cold") {
      if (
        path === account &&
        request.headers["x-test-case"] === "formatting-offline"
      ) {
        assert.equal(request.method, "GET");
        checkCredential();
        assert.equal(owner, progress.probes % 2 === 0);
        progress.probes++;
      } else if (phase === "cold" && path === preferences) {
        // Cold account startup reads preferences along with its team list.
        checkCredential();
        assert(owner);
        assert.equal(request.method, "GET");
        assert.equal(url.search, "");
        assert.equal(
          coldDirectoryPreferences,
          false,
          "Unexpected extra offline preference read",
        );
        coldDirectoryPreferences = true;
      } else {
        assert.notEqual(
          path,
          preferences,
          "The offline editor attempted a preference request",
        );
      }
      request.destroy();
      return true;
    }
    if (path !== preferences) return false;
    checkCredential();
    assert.equal(url.search, "");
    response.setHeader("Content-Type", "application/json");
    if (request.method === "GET") {
      if (owner) progress.ownerReads++;
      else progress.peerReads++;
      const state = owner ? ownerValues : formattingPeer.initial;
      response.end(
        JSON.stringify(
          Object.entries(state).map(([name, value]) => ({
            user_id: scope.id,
            category: "advanced_text_editor",
            name,
            value: String(value),
          })),
        ),
      );
    } else {
      assert(owner);
      assert.equal(request.method, "PUT");
      const next = formattingWrites[progress.writes];
      assert(next, "Unexpected extra preference write");
      const [name, value] = next;
      assert.deepEqual(await json(request), [
        {
          user_id: scope.id,
          category: "advanced_text_editor",
          name,
          value: String(value),
        },
      ]);
      ownerValues[name] = value;
      progress.writes++;
      response.end(JSON.stringify({ status: "OK" }));
    }
    return true;
  };
}
