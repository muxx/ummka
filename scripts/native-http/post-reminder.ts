import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json } from "node:stream/consumers";
import {
  reminderReceiptCase,
  reminderWrites,
} from "../webview-check/post-reminder.ts";

export { reminderReceiptCase };

export function postReminderFixture(
  userId: string,
  hold: (name: string, req: IncomingMessage, res: ServerResponse) => void,
) {
  let seen = 0;
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL) {
      const route =
        /^(\/team\/chat)?\/api\/v4\/users\/[^/]+\/posts\/[^/]+\/reminder$/u;
      if (!route.test(url.pathname)) return false;
      const next = reminderWrites[seen++];
      assert(next, "The signed reminder repeated its write");
      const [prefix, code, time] = next;
      assert.equal(
        url.pathname,
        `${prefix}/api/v4/users/${userId}/posts/${code.repeat(26)}/reminder`,
      );
      assert.equal(url.search, "");
      assert.equal(req.method, "POST");
      assert.equal(req.headers.cookie, undefined);
      assert.equal(
        req.headers.authorization,
        prefix
          ? "Bearer fixture-prefixed-session"
          : "Bearer fixture-root-session",
      );
      assert.equal(req.headers["content-type"], "application/json");
      assert.deepEqual(await json(req), { target_time: time });

      if (code === "s") hold(reminderReceiptCase, req, res);
      else if (code === "l") req.socket.destroy();
      else if (code === "b") res.writeHead(204).end();
      else {
        const status =
          code === "f" ? 403 : code === "i" ? 500 : code === "a" ? 201 : 200;
        res.writeHead(status, { "content-type": "application/json" });
        res.end(
          JSON.stringify(
            status >= 400
              ? { status_code: status }
              : { status: code === "c" ? "pending" : "OK" },
          ),
        );
      }
      return true;
    },
    verify() {
      assert.equal(seen, reminderWrites.length);
      console.log(
        "Signed post reminders verified at both paths with one POST per intent.",
      );
    },
  };
}
