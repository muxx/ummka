import assert from "node:assert/strict";
import { accountPresence } from "../../../src/mattermost/account-presence.ts";
import {
  Configuration,
  ResponseError,
  StatusApi,
} from "../../../vendor/mattermost/index.js";

type Participant = { id: string; token: string };

export async function checkUserPresence(
  basePath: string,
  admin: string,
  reader: Participant,
  peer: Participant,
) {
  const statuses = new StatusApi(
    new Configuration({ basePath, accessToken: reader.token }),
  );
  const minute = Math.floor(Date.now() / 60_000) * 60 + 3600;
  const peerApi = new StatusApi(
    new Configuration({ basePath, accessToken: peer.token }),
  );
  const own = (status: string, dndEndTime?: number) => ({
    userId: peer.id,
    updateUserStatusRequest: { userId: peer.id, status, dndEndTime },
  });
  const ownState = async (status: string, dndEndTime?: number) => {
    const row = await peerApi.updateUserStatus(own(status, dndEndTime));
    assert.equal(row.userId, peer.id);
    assert.equal(row.status, status);
    assert.equal(row.manual, status !== "online");
    const confirmed = await statuses.getUsersStatusesByIds({
      requestBody: [peer.id],
    });
    assert.equal(confirmed.length, 1);
    assert.deepEqual(confirmed[0], row);
    return row;
  };
  await ownState("away");
  await ownState("offline");
  await ownState("online");
  assert.equal((await ownState("dnd", 0)).dndEndTime, 0);
  assert.equal((await ownState("dnd", minute + 29)).dndEndTime, minute);
  const unknown = "q".repeat(26);
  const rows = await statuses.getUsersStatusesByIds({
    requestBody: [unknown, reader.id, peer.id],
  });
  assert.equal(rows.length, 3);
  const byId = new Map(rows.map((s) => [s.userId, s]));
  assert.ok(byId.has(reader.id));
  const colleague = byId.get(peer.id);
  assert.equal(colleague?.status, "dnd");
  assert.equal(colleague?.manual, true);
  assert.equal(colleague?.dndEndTime, minute);
  assert.ok(Number.isSafeInteger(colleague?.lastActivityAt));
  const missing = byId.get(unknown);
  assert.equal(missing?.status, "offline");
  assert.equal(missing?.manual, false);
  assert.equal(missing?.lastActivityAt, 0);
  assert.equal(missing?.dndEndTime, 0);
  for (const requestBody of [[], ["short"]]) {
    await assert.rejects(
      statuses.getUsersStatusesByIds({ requestBody }),
      (error: unknown) =>
        error instanceof ResponseError && error.response.status === 400,
    );
  }
  let loseReply = false;
  const readbackTraffic: string[] = [];
  const observed = accountPresence(
    new Configuration({
      basePath,
      accessToken: reader.token,
      fetchApi: async (url, init) => {
        if (loseReply) {
          readbackTraffic.push(String(init?.method));
          if (init?.method === "POST")
            assert.deepEqual(JSON.parse(String(init.body)), [reader.id]);
        }
        const response = await fetch(url, init);
        if (loseReply && init?.method === "PUT") {
          assert.equal(response.status, 200);
          await response.arrayBuffer();
          throw TypeError("The test discarded the successful reply.", {
            cause: "network",
          });
        }
        return response;
      },
    }),
    reader.id,
  );
  try {
    await new Promise<void>((resolve, reject) => {
      observed.watch([reader.id, peer.id, peer.id, unknown], (issue) => {
        if (issue) reject(Error(issue));
        else resolve();
      });
      observed.setActive(true);
    });
    const peerPresence = observed.get(peer.id);
    assert.equal(peerPresence?.status, "dnd");
    assert.equal(peerPresence.manual, true);
    assert.equal(peerPresence.dndEndTime, minute);
    assert.ok(Number.isSafeInteger(peerPresence.lastActivityAt));
    assert.equal(observed.get(unknown)?.status, "offline");
    assert.equal(observed.get(reader.id)?.userId, reader.id);
    const changed = await observed.setOwn({
      status: "dnd",
      dndEndTime: minute + 29,
    });
    assert.equal(changed.userId, reader.id);
    assert.equal(observed.get(reader.id)?.dndEndTime, minute);
    const [verified] = await peerApi.getUsersStatusesByIds({
      requestBody: [reader.id],
    });
    assert.deepEqual(verified, changed);
    assert.equal((await observed.setOwn({ status: "online" })).manual, false);
    console.log(
      "Confirmed account status write and independent readback matched.",
    );
    observed.setActive(false);
    loseReply = true;
    await assert.rejects(
      observed.setOwn({ status: "dnd", dndEndTime: minute + 29 }),
    );
    assert.equal(observed.get(reader.id)?.status, "online");
    const actual = await observed.refreshOwn();
    loseReply = false;
    const [independent] = await peerApi.getUsersStatusesByIds({
      requestBody: [reader.id],
    });
    assert.deepEqual(actual, independent);
    assert.equal(actual.status, "dnd");
    assert.equal(actual.dndEndTime, minute);
    assert.deepEqual(readbackTraffic, ["PUT", "POST"]);
    assert.equal((await observed.setOwn({ status: "online" })).manual, false);
    console.log(
      "One owner-only account read confirmed the discarded status reply and server minute.",
    );
  } finally {
    observed.close();
  }
  const anonymous = new StatusApi(new Configuration({ basePath }));
  await assert.rejects(
    anonymous.getUsersStatusesByIds({ requestBody: [peer.id] }),
    (error: unknown) =>
      error instanceof ResponseError && error.response.status === 401,
  );
  const expectsStatus = (code: number) => (error: unknown) =>
    error instanceof ResponseError && error.response.status === code;
  await assert.rejects(
    anonymous.updateUserStatus(own("online")),
    expectsStatus(401),
  );
  await assert.rejects(
    statuses.updateUserStatus(own("online")),
    expectsStatus(403),
  );
  await assert.rejects(
    peerApi.updateUserStatus({ ...own("away"), userId: reader.id }),
    expectsStatus(400),
  );
  await assert.rejects(
    peerApi.updateUserStatus(own("ooo")),
    expectsStatus(400),
  );
  assert.equal((await ownState("online")).dndEndTime, minute);

  const headers = {
    Authorization: `Bearer ${admin}`,
    "Content-Type": "application/json",
  };
  const full = await fetch(`${basePath}/api/v4/config`, { headers });
  assert.equal(full.status, 200);
  const original = (await full.json()).ServiceSettings.EnableUserStatuses;
  assert.equal(original, true);
  async function configure(value: boolean) {
    const changed = await fetch(`${basePath}/api/v4/config/patch`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ ServiceSettings: { EnableUserStatuses: value } }),
    });
    assert.equal(changed.status, 200);
    await changed.body?.cancel();
  }
  try {
    await configure(false);
    const disabled = await peerApi
      .updateUserStatus(own("away"))
      .catch((error: unknown) => error);
    assert.ok(disabled instanceof ResponseError);
    assert.equal(disabled.response.status, 404);
    const problem = await disabled.response.json();
    assert.equal(problem.id, "api.status.user_not_found.app_error");
    assert.equal(problem.status_code, 404);
    assert.deepEqual(
      await statuses.getUsersStatusesByIds({ requestBody: [peer.id] }),
      [],
    );
  } finally {
    await configure(original);
  }
  console.log(
    "Signed status PUT verified all four states, Unix-second rounding, readback, access errors and disabled statuses.",
  );
}
