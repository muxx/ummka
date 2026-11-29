import { expect, test, vi } from "vitest";
import {
  projectTeamSidebar,
  type TeamSidebar,
} from "../mattermost/team-sidebar.ts";
import { openChannelManagementWrite } from "./channel-management-write.ts";
import type { WorkspaceRead } from "./workspace-data.ts";

const teamId = "t".repeat(26);
const channelId = "c".repeat(26);
const other = "o".repeat(26);
const create = {
  kind: "create",
  fields: { type: "P", name: "releases", displayName: "Релизы" },
} as const;
const base = {
  name: "releases",
  displayName: "Релизы",
  header: "Тема",
  purpose: "Описание",
};
const applied = { kind: "applied", channelId } as const;
const unknown = { kind: "unconfirmed" } as const;

function account() {
  const createTeamChannel = vi
    .fn<Parameters<typeof openChannelManagementWrite>[0]["createTeamChannel"]>()
    .mockResolvedValue(applied);
  return { createTeamChannel };
}

function snapshot(
  ...rows: (Partial<typeof base> & {
    id?: string;
    kind?: "O" | "P";
    deleteAt?: number;
  })[]
): WorkspaceRead<TeamSidebar> {
  return {
    status: "ready",
    value: {
      selectedChannel: null,
      data: projectTeamSidebar({
        teamId,
        categories: [],
        channels: rows.map(
          ({ id = channelId, kind = "P", deleteAt = 0, ...fields }) => ({
            channel: { id, type: kind, deleteAt, ...base, ...fields },
            membership: { channelId: id },
          }),
        ),
      }),
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("a creation opens only its confirmed active ID after a fresh membership read", async () => {
  const signed = account();
  const form = openChannelManagementWrite(signed, teamId);
  const pending = deferred<typeof applied>();
  signed.createTeamChannel.mockReturnValueOnce(pending.promise);
  expect(await form.submit(create.fields, false, true)).toBeUndefined();
  expect(await form.submit(create.fields, true, false)).toBeUndefined();
  const first = form.submit(create.fields, true, true);
  expect(await form.submit(create.fields, true, true)).toBeUndefined();
  pending.resolve(applied);
  await expect(first).resolves.toEqual(applied);
  const before = snapshot({ id: other });
  expect(form.beginRead(before)).toBe(true);
  expect(form.beginRead(before)).toBe(false);
  expect(form.finishRead(before)).toBeUndefined();
  expect(
    form.finishRead({ value: before.value, status: "refreshing" }),
  ).toBeUndefined();
  expect(form.finishRead({ value: before.value, status: "network" })).toEqual({
    kind: "readFailed",
  });
  expect(form.beginRead(before)).toBe(true);
  expect(form.finishRead(snapshot({ id: other }, { kind: "O" }))).toEqual({
    kind: "missing",
  });
  expect(form.beginRead(before)).toBe(true);
  expect(form.finishRead(snapshot({ deleteAt: 1 }))).toEqual({
    kind: "missing",
  });
  expect(form.beginRead(before)).toBe(true);
  expect(
    form.finishRead(snapshot({ displayName: "Серверное название" })),
  ).toMatchObject({
    kind: "ready",
    channel: { id: channelId, kind: "P", displayName: "Серверное название" },
  });
  expect(await form.submit(create.fields, true, true)).toBeUndefined();
  expect(signed.createTeamChannel).toHaveBeenCalledExactlyOnceWith(
    teamId,
    create.fields,
    expect.any(AbortSignal),
  );
});

test("unknown creation has no addressed read or next write even when the address matches", async () => {
  const signed = account();
  signed.createTeamChannel.mockResolvedValue(unknown);
  const form = openChannelManagementWrite(signed, teamId);
  expect(await form.submit(create.fields, true, true)).toEqual(unknown);
  expect(form.beginRead(snapshot({}))).toBe(false);
  expect(form.finishRead(snapshot({}))).toBeUndefined();
  expect(await form.submit(create.fields, true, true)).toBeUndefined();
  expect(signed.createTeamChannel).toHaveBeenCalledOnce();
});

test("cancelling after a receipt prevents navigation when membership arrives", async () => {
  const signed = account();
  const form = openChannelManagementWrite(signed, teamId);
  expect(await form.submit(create.fields, true, true)).toEqual(applied);
  expect(form.beginRead(snapshot())).toBe(true);
  form.close();
  expect(form.finishRead(snapshot({}))).toBeUndefined();
  expect(form.beginRead(snapshot({}))).toBe(false);
  expect(signed.createTeamChannel).toHaveBeenCalledOnce();
});

test("a signed refusal permits an explicit corrected submission, with the old fields intact", async () => {
  const signed = account();
  const refusal = {
    kind: "refused",
    refusal: {
      status: 400,
      code: "store.sql_channel.save_channel.exists.app_error",
      message: null,
    },
  } as const;
  signed.createTeamChannel.mockResolvedValueOnce(refusal);
  const form = openChannelManagementWrite(signed, teamId);
  expect(await form.submit(create.fields, true, true)).toEqual(refusal);
  expect(form.beginRead(snapshot({}))).toBe(false);
  expect(signed.createTeamChannel).toHaveBeenCalledOnce();
  const corrected = { ...create.fields, name: "releases-v2" };
  expect(await form.submit(corrected, true, true)).toEqual(applied);
  expect(
    signed.createTeamChannel.mock.calls.map(([, fields]) => fields),
  ).toEqual([create.fields, corrected]);
});

test("a team or account change closes the former form before a late confirmation can navigate", async () => {
  const old = account();
  const next = account();
  const wait = deferred<typeof applied>();
  old.createTeamChannel.mockReturnValueOnce(wait.promise);
  const previous = openChannelManagementWrite(old, teamId);
  const first = previous.submit(create.fields, true, true);
  previous.close();
  const newTeam = "n".repeat(26);
  const current = openChannelManagementWrite(next, newTeam);
  expect(await current.submit(create.fields, true, true)).toEqual(applied);
  wait.resolve(applied);
  await expect(first).resolves.toBeUndefined();
  expect(old.createTeamChannel.mock.calls[0][2]?.aborted).toBe(true);
  expect(previous.beginRead(snapshot({}))).toBe(false);
  expect(current.beginRead(snapshot())).toBe(true);
  expect(current.finishRead(snapshot({}))).toMatchObject({ kind: "ready" });
  expect(next.createTeamChannel).toHaveBeenCalledExactlyOnceWith(
    newTeam,
    create.fields,
    expect.any(AbortSignal),
  );
});
