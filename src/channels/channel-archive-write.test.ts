import { expect, test, vi } from "vitest";
import {
  projectTeamSidebar,
  type TeamSidebar,
} from "../mattermost/team-sidebar.ts";
import { openChannelArchiveChange } from "./channel-archive-write.ts";
import type { WorkspaceRead } from "./workspace-data.ts";

const teamId = "t".repeat(26);
const channel = { id: "c".repeat(26), kind: "P" };
const applied = { kind: "applied", channelId: channel.id } as const;

function account() {
  return {
    changeTeamChannelArchive: vi
      .fn<
        Parameters<
          typeof openChannelArchiveChange
        >[0]["changeTeamChannelArchive"]
      >()
      .mockResolvedValue(applied),
  };
}
function sidebar(
  ...rows: { id: string; kind: string; deleteAt: number }[]
): WorkspaceRead<TeamSidebar> {
  return {
    status: "ready",
    value: {
      selectedChannel: channel.id,
      data: projectTeamSidebar({
        teamId,
        categories: [],
        channels: rows.map(({ id, kind, deleteAt }) => ({
          channel: {
            id,
            type: kind,
            deleteAt,
            name: "team-room",
            displayName: "Team Room",
          },
          membership: { channelId: id },
        })),
      }),
    },
  };
}

test.each(["archive", "restore"] as const)(
  "%s needs a fresh member row for the same ID/type after the signed response",
  async (action) => {
    const signed = account();
    const change = openChannelArchiveChange(signed, teamId, channel, action);
    const before = sidebar({
      ...channel,
      deleteAt: action === "archive" ? 0 : 55,
    });
    const after = sidebar({
      ...channel,
      deleteAt: action === "archive" ? 55 : 0,
    });
    expect(change.beginRead(before)).toBe(false);
    expect(await change.submit()).toEqual(applied);
    expect(await change.submit()).toBeUndefined();
    expect(change.beginRead(before)).toBe(true);
    expect(change.finishRead(before)).toBeUndefined();
    expect(
      change.finishRead({ status: "refreshing", value: after.value }),
    ).toBeUndefined();
    expect(change.finishRead({ status: "network", value: before.value })).toBe(
      "failed",
    );
    expect(change.beginRead(before)).toBe(true);
    expect(change.finishRead(after)).toBe("changed");
    expect(signed.changeTeamChannelArchive).toHaveBeenCalledExactlyOnceWith(
      { teamId, channelId: channel.id },
      action,
      expect.any(AbortSignal),
    );
  },
);
test("an absent or different row cannot prove either archive state even with an acknowledgement", async () => {
  const different = [
    sidebar(),
    sidebar({ id: "x".repeat(26), kind: "P", deleteAt: 20 }),
    sidebar({ ...channel, kind: "O", deleteAt: 20 }),
    { status: "forbidden", value: null } as const,
  ];
  for (const result of different) {
    const signed = account();
    const change = openChannelArchiveChange(signed, teamId, channel, "archive");
    expect(await change.submit()).toEqual(applied);
    expect(change.beginRead(sidebar())).toBe(true);
    expect(change.finishRead(result)).toBe("missing");
    expect(await change.submit()).toBeUndefined();
    expect(signed.changeTeamChannelArchive).toHaveBeenCalledOnce();
  }
});
test("a lost response permits an explicit new archive attempt after verification of the previous state", async () => {
  const signed = account();
  signed.changeTeamChannelArchive.mockResolvedValueOnce({
    kind: "unconfirmed",
  });
  const change = openChannelArchiveChange(signed, teamId, channel, "archive");
  expect(await change.submit()).toEqual({ kind: "unconfirmed" });
  expect(await change.submit()).toBeUndefined();
  expect(change.beginRead(sidebar())).toBe(true);
  expect(change.finishRead(sidebar({ ...channel, deleteAt: 0 }))).toBe(
    "unchanged",
  );
  expect(signed.changeTeamChannelArchive).toHaveBeenCalledOnce();
  expect(await change.submit()).toEqual(applied);
  expect(signed.changeTeamChannelArchive).toHaveBeenCalledTimes(2);
});
test("closing an owned archive prevents a delayed confirmation from starting a read", async () => {
  const signed = account();
  let accept!: (receipt: typeof applied) => void;
  signed.changeTeamChannelArchive.mockReturnValueOnce(
    new Promise((resolve) => {
      accept = resolve;
    }),
  );
  const change = openChannelArchiveChange(signed, teamId, channel, "restore");
  const pending = change.submit();
  expect(await change.submit()).toBeUndefined();
  change.close();
  accept(applied);
  expect(await pending).toBeUndefined();
  expect(change.beginRead(sidebar())).toBe(false);
  expect(signed.changeTeamChannelArchive.mock.calls[0][2]?.aborted).toBe(true);
});
