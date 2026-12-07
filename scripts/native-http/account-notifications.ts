import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";

export function accountNotificationFixture() {
  const me = "/Notify%20Site/api/v4/users/me";
  const user = "u".repeat(26);
  const props: Record<string, string> = {
    desktop: "mention",
    desktop_sound: "true",
    desktop_notification_sound: "Upstairs",
    "plugin.fixture": "unchanged",
  };
  let refuse = true;
  return (req: IncomingMessage, res: ServerResponse) => {
    if (req.url !== me && req.url !== me + "/patch") return false;
    assert.equal(req.headers.authorization, "Bearer fixture-notifications");
    res.setHeader("Content-Type", "application/json");
    if (req.method === "GET") {
      assert.equal(req.url, me);
      res.end(JSON.stringify({ id: user, notify_props: props }));
      return true;
    }
    assert.equal(req.url, me + "/patch");
    assert.equal(req.method, "PUT");
    if (refuse) {
      refuse = false;
      res.writeHead(403).end("{}");
      return true;
    }
    let body = "";
    req.setEncoding("utf8").on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      const patch = JSON.parse(body);
      assert.deepEqual(Object.keys(patch), ["notify_props"]);
      assert.equal(patch.notify_props["plugin.fixture"], "unchanged");
      assert.equal(patch.notify_props.desktop_notification_sound, "Upstairs");
      // A stale concurrent write would restore this field to "true".
      if (props.desktop_sound === "false")
        assert.equal(patch.notify_props.desktop_sound, "false");
      if (props.desktop === "none")
        assert.equal(patch.notify_props.desktop, "none");
      Object.assign(props, patch.notify_props);
      res.end(JSON.stringify({ id: user, notify_props: props }));
    });
    return true;
  };
}
