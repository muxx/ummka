import { expect, test, vi } from "vitest";
import {
  projectTeamSidebar,
  type TeamSidebar,
} from "../mattermost/team-sidebar.ts";
import {
  changedChannelProperties,
  openChannelPropertyEdit,
} from "./channel-property-edit.ts";
import type { WorkspaceRead } from "./workspace-data.ts";

const teamId = "t".repeat(26);
const id = "c".repeat(26);
const channel = { id, kind: "O" };
const properties = {
  displayName: "Дизайн",
  name: "design",
  header: "Текущий заголовок",
  purpose: "Текущее описание",
};
const newerTitle = "Дизайн · 2026";
const peerTitle = "Дизайн · 2027";
const peerPurpose = "Описание обновил коллега.";

function snapshot(
  fields: Partial<typeof properties> = {},
  deleteAt = 0,
  channelId = id,
): WorkspaceRead<TeamSidebar> {
  return {
    status: "ready",
    value: {
      selectedChannel: null,
      data: projectTeamSidebar({
        teamId,
        categories: [],
        channels: [
          {
            channel: {
              id: channelId,
              type: "O",
              deleteAt,
              ...properties,
              ...fields,
            },
            membership: { channelId },
          },
        ],
      }),
    },
  };
}
function account() {
  return {
    patchTeamChannel: vi
      .fn<Parameters<typeof openChannelPropertyEdit>[0]["patchTeamChannel"]>()
      .mockResolvedValue({ kind: "applied", channelId: id }),
  };
}

test("patch sends changed intent, preserves the main channel URL and permits clearing", () => {
  expect(changedChannelProperties(properties, properties)).toEqual({});
  expect(
    changedChannelProperties(properties, {
      ...properties,
      displayName: ` ${newerTitle} `,
      header: " ",
      purpose: "",
    }),
  ).toEqual({ displayName: newerTitle, header: "", purpose: "" });
  expect(
    changedChannelProperties(
      { ...properties, name: "town-square" },
      { ...properties, name: "another", displayName: newerTitle },
    ),
  ).toEqual({ displayName: newerTitle });
  expect(
    changedChannelProperties(
      properties,
      { ...properties, displayName: newerTitle, header: "Мой заголовок" },
      { ...properties, displayName: newerTitle, purpose: peerPurpose },
    ),
  ).toEqual({ header: "Мой заголовок" });
});

test("late signed response cannot arm a read after scope closes; duplicate write stays blocked", async () => {
  const signed = account();
  let resolve!: (value: { kind: "unconfirmed" }) => void;
  signed.patchTeamChannel.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const operation = openChannelPropertyEdit(signed, teamId, channel);
  const patch = { displayName: newerTitle };
  const pending = operation.save(patch);
  expect(await operation.save(patch)).toBeUndefined();
  operation.close();
  resolve({ kind: "unconfirmed" });
  expect(await pending).toBeUndefined();
  expect(operation.beginRead(snapshot())).toBe(false);
  expect(signed.patchTeamChannel.mock.calls[0][2]?.aborted).toBe(true);
  expect(signed.patchTeamChannel).toHaveBeenCalledExactlyOnceWith(
    { teamId, channelId: id },
    patch,
    expect.any(AbortSignal),
  );
});

test("a confirmed write rereads the active same ID and can publish newer server fields", async () => {
  const signed = account();
  const operation = openChannelPropertyEdit(signed, teamId, channel);
  const before = snapshot();
  await operation.save({ displayName: newerTitle });
  expect(operation.beginRead(before)).toBe(true);
  expect(operation.finishRead(before)).toBeUndefined();
  expect(
    operation.finishRead({ status: "refreshing", value: before.value }),
  ).toBeUndefined();
  expect(
    operation.finishRead({ status: "network", value: before.value }),
  ).toEqual({
    kind: "readFailed",
    confirmed: true,
  });
  expect(operation.beginRead(before)).toBe(true);
  expect(
    operation.finishRead(
      snapshot({ displayName: peerTitle, purpose: peerPurpose }),
    ),
  ).toEqual({
    kind: "saved",
  });
  expect(signed.patchTeamChannel).toHaveBeenCalledOnce();
});

test("an unknown response verifies the same ID and exposes peer values before another write", async () => {
  const signed = account();
  signed.patchTeamChannel.mockResolvedValueOnce({ kind: "unconfirmed" });
  const operation = openChannelPropertyEdit(signed, teamId, channel);
  const patch = { displayName: newerTitle };
  await operation.save(patch);
  expect(await operation.save(patch)).toBeUndefined();
  const before = snapshot();
  expect(operation.beginRead(before)).toBe(true);
  expect(
    operation.finishRead(
      snapshot({ displayName: peerTitle, purpose: peerPurpose }),
    ),
  ).toMatchObject({
    kind: "conflict",
    different: ["displayName"],
    current: { displayName: peerTitle, purpose: peerPurpose },
  });
  expect(signed.patchTeamChannel).toHaveBeenCalledOnce();
  await operation.save(patch);
  expect(
    signed.patchTeamChannel.mock.calls.map(([, fields]) => fields),
  ).toEqual([patch, patch]);
});

test("a matching read resolves a lost reply; an archived or different ID ends verification", async () => {
  for (const [read, kind] of [
    [snapshot({ displayName: newerTitle }), "saved"],
    [snapshot({}, 42), "unavailable"],
    [snapshot({}, 0, "x".repeat(26)), "unavailable"],
  ] as const) {
    const signed = account();
    signed.patchTeamChannel.mockResolvedValueOnce({ kind: "unconfirmed" });
    const operation = openChannelPropertyEdit(signed, teamId, channel);
    await operation.save({ displayName: newerTitle });
    expect(operation.beginRead(snapshot())).toBe(true);
    expect(operation.finishRead(read)).toEqual({ kind });
    expect(signed.patchTeamChannel).toHaveBeenCalledOnce();
  }
});
