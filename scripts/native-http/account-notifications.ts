import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";

export function accountNotificationFixture() {
  const me = "/Notify%20Site/api/v4/users/me";
  const user = "u".repeat(26);
  let props: Record<string, string> = {
    desktop: "mention",
    email: "true",
    mention_keys: "OPS, releases,İ,ΟΣ,Ɤ",
    desktop_sound: "true",
    desktop_notification_sound: "Upstairs",
    "plugin.fixture": "unchanged",
  };
  let nickname = "";
  let interval408 = false;
  let nicknameReceived!: () => void;
  let nicknameStalled!: () => void;
  let releaseNickname!: () => void;
  const pausedNickname = new Promise<void>((done) => {
    nicknameReceived = done;
  });
  const stalledNickname = new Promise<void>((done) => {
    nicknameStalled = done;
  });
  const resumeNickname = new Promise<void>((done) => {
    releaseNickname = done;
  });
  let retireAt: "read" | "put" | undefined;
  let markRetirement!: () => void;
  let retirement: Promise<void>;
  let refuse = true;
  let interval: unknown;
  const expectedIntervals = ["0", "0", "0", "900", "0", "0"];
  let refuseFirstEmail = true;
  let refuseVerification = true;
  let cutNext = false;
  let delayNext = false;
  let finishLate!: () => void;
  let committed!: () => void;
  const late = new Promise<void>((resolve) => {
    finishLate = resolve;
  });
  const persisted = new Promise<void>((resolve) => {
    committed = resolve;
  });
  let stallNextRead = false;
  let markReading!: () => void;
  const reading = new Promise<void>((resolve) => {
    markReading = resolve;
  });
  let markStalled!: () => void;
  const stalled = new Promise<void>((resolve) => {
    markStalled = resolve;
  });
  let markReceived!: () => void;
  let finishWrite!: () => void;
  const received = new Promise<void>((resolve) => {
    markReceived = resolve;
  });
  const release = new Promise<void>((resolve) => {
    finishWrite = resolve;
  });
  return (req: IncomingMessage, res: ServerResponse) => {
    if (!req.url?.startsWith(me)) return false;
    assert.equal(req.headers.authorization, "Bearer fixture-notifications");
    res.setHeader("Content-Type", "application/json");
    if (req.url === me + "?gate=interval-408") {
      interval408 = true;
      res.end("{}");
      return true;
    }
    if (
      req.url === me + "?gate=await-nickname" ||
      req.url === me + "?gate=await-stalled-nickname"
    ) {
      void (
        req.url.endsWith("stalled-nickname") ? stalledNickname : pausedNickname
      ).then(() => res.end("{}"));
      return true;
    }
    if (req.url === me + "?gate=release-nickname") {
      releaseNickname();
      res.end("{}");
      return true;
    }
    if (
      req.url === me + "?gate=retire-read" ||
      req.url === me + "?gate=retire-put"
    ) {
      retireAt = req.url.endsWith("-read") ? "read" : "put";
      retirement = new Promise<void>((resolve) => {
        markRetirement = resolve;
      });
      res.end("{}");
      return true;
    }
    if (req.url === me + "?gate=await-retirement") {
      void retirement.then(() => res.end("{}"));
      return true;
    }
    if (
      req.url === me + "?gate=cut-next" ||
      req.url === me + "?gate=delay-next"
    ) {
      cutNext = req.url.endsWith("cut-next");
      delayNext = req.url.endsWith("delay-next");
      res.end("{}");
      return true;
    }
    if (req.url === me + "?gate=finish-late") {
      finishLate();
      void persisted.then(() => res.end("{}"));
      return true;
    }
    if (req.url === me + "?gate=arm-read") {
      stallNextRead = true;
      res.end("{}");
      return true;
    }
    if (req.url === me + "?gate=reading") {
      void reading.then(() => res.end("{}"));
      return true;
    }
    if (req.url === me + "?gate=stalled") {
      void stalled.then(() => res.end("{}"));
      return true;
    }
    if (req.url === me + "?gate=received") {
      void received.then(() => res.end("{}"));
      return true;
    }
    if (req.url === me + "?gate=release") {
      finishWrite();
      res.end("{}");
      return true;
    }
    if (req.url === me + "/preferences") {
      assert.equal(req.method, "PUT");
      let body = "";
      req.setEncoding("utf8").on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        const [pref] = JSON.parse(body);
        assert.deepEqual(pref, {
          user_id: user,
          category: "notifications",
          name: "email_interval",
          value: expectedIntervals.shift(),
        });
        interval = pref;
        if (interval408) {
          interval408 = false;
          res.writeHead(408).end("{}");
          return;
        }
        res.end(JSON.stringify({ status: "OK" }));
      });
      return true;
    }
    if (req.url === me + "/preferences/notifications/name/email_interval") {
      assert.equal(req.method, "GET");
      if (refuseVerification) {
        refuseVerification = false;
        res.writeHead(503).end("{}");
      } else res.end(JSON.stringify(interval));
      return true;
    }
    if (req.method === "GET") {
      assert.equal(req.url, me);
      if (retireAt === "read") {
        retireAt = undefined;
        markRetirement();
        return true;
      }
      if (stallNextRead) {
        stallNextRead = false;
        markReading();
        return true;
      }
      res.end(JSON.stringify({ id: user, nickname, notify_props: props }));
      return true;
    }
    if (req.url === me + "/status/custom") {
      assert.equal(nickname, "Paused");
      assert.ok(req.method === "PUT" || req.method === "DELETE");
      req.resume();
      res.end(JSON.stringify({ status: "OK" }));
      return true;
    }
    assert.equal(req.url, me + "/patch");
    assert.equal(req.method, "PUT");
    if (refuse) {
      refuse = false;
      res.writeHead(403).end("{}");
      return true;
    }
    if (interval && refuseFirstEmail) {
      refuseFirstEmail = false;
      res.writeHead(403).end("{}");
      return true;
    }
    let body = "";
    req.setEncoding("utf8").on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", async () => {
      const patch = JSON.parse(body);
      if (Object.hasOwn(patch, "nickname")) {
        assert.deepEqual(Object.keys(patch), ["nickname"]);
        if (patch.nickname === "Paused") {
          const snapshot = { ...props };
          nicknameReceived();
          await resumeNickname;
          props = snapshot;
        } else if (patch.nickname === "Stalled") {
          nicknameStalled();
          return;
        } else assert.equal(patch.nickname, "Desk");
        nickname = patch.nickname;
        res.end(JSON.stringify({ id: user, nickname, notify_props: props }));
        return;
      }
      if (retireAt === "put") {
        retireAt = undefined;
        markRetirement();
        return;
      }
      // Mattermost commits the profile snapshot it loaded at the start of this handler.
      const previousNickname = nickname;
      assert.deepEqual(Object.keys(patch), ["notify_props"]);
      assert.equal(patch.notify_props["plugin.fixture"], "unchanged");
      assert.equal(patch.notify_props.desktop_notification_sound, "Upstairs");
      // A stale concurrent write would restore this field to "true".
      if (props.desktop_sound === "false")
        assert.equal(patch.notify_props.desktop_sound, "false");
      if (props.desktop === "none")
        assert.equal(patch.notify_props.desktop, "none");
      if (patch.notify_props.push === "all" && props.push !== "all") {
        markReceived();
        await release;
      }
      const stall =
        patch.notify_props.desktop_threads === "mention" &&
        props.desktop_threads === undefined;
      const delayed = delayNext;
      if (delayed) {
        delayNext = false;
        await late;
      }
      nickname = previousNickname;
      props = { ...patch.notify_props };
      // Capture the two forms returned by the real supported servers, independently of host Unicode.
      if (props.mention_keys === "OPS, releases,İ,ΟΣ,Ɤ")
        props.mention_keys = "ops,releases,i,οσ,Ɤ";
      if (delayed) committed();
      if (cutNext) {
        cutNext = false;
        res.write('{"id":', () => res.destroy());
        return;
      }
      if (stall) {
        res.write('{"id":');
        markStalled();
        return;
      }
      res.end(JSON.stringify({ id: user, nickname, notify_props: props }));
    });
    return true;
  };
}
