import type { ChannelMembership } from "./own-channel-membership.ts";
import type { TeamSidebar } from "./team-sidebar.ts";

type Write = { teamId: string; needsCheck: boolean; markJoined: () => void };

type Departure = {
  teamId: string;
  channelId: string;
  joined: boolean;
  signal: AbortSignal;
  settle: () => void;
};

// A pending leave belongs to the account. Any join entry point can supersede
// it once the device has applied the join and stored a subsequent signed list.
export function createChannelMembershipChanges() {
  const departures = new Map<string, Departure>();
  const writes = new Map<string, Write>();
  function beginJoin(teamId: string, channelId: string) {
    const departure = departures.get(channelId);
    return () => {
      if (departure?.teamId === teamId) departure.joined = true;
    };
  }
  return {
    beginWrite(teamId: string, channelId: string) {
      const write = {
        teamId,
        needsCheck: false,
        markJoined: beginJoin(teamId, channelId),
      };
      writes.set(channelId, write);
      return {
        markJoined: write.markJoined,
        requireJoinCheck() {
          write.needsCheck = true;
        },
        finish() {
          if (!write.needsCheck && writes.get(channelId) === write)
            writes.delete(channelId);
        },
      };
    },
    needsJoinCheck(teamId: string, channelId: string) {
      const write = writes.get(channelId);
      const departure = departures.get(channelId);
      return (
        (write?.teamId === teamId && write.needsCheck) ||
        (departure?.teamId === teamId && departure.joined)
      );
    },
    async verifyPendingJoins(
      teamId: string,
      verify: (id: string) => Promise<ChannelMembership>,
    ) {
      const checked: { id: string; write: Write; state: ChannelMembership }[] =
        [];
      for (const [id, write] of [...writes]) {
        if (
          write.teamId !== teamId ||
          !write.needsCheck ||
          writes.get(id) !== write
        )
          continue;
        const state = await verify(id);
        if (writes.get(id) !== write)
          throw Error("Channel membership check superseded");
        if (state === "member") write.markJoined();
        checked.push({ id, write, state });
      }
      function validate(rows: TeamSidebar["data"]["channels"]) {
        for (const { id, write, state } of checked) {
          if (
            writes.get(id) !== write ||
            rows.some((row) => row.id === id) !== (state === "member")
          )
            throw Error("Channel membership changed during verification");
        }
      }
      return {
        validate,
        async stored(read: () => Promise<TeamSidebar | null>) {
          if (!checked.length) return;
          const sidebar = await read();
          if (!sidebar) throw Error("Channel membership could not be saved");
          validate(sidebar.data.channels);
          for (const { id } of checked) writes.delete(id);
        },
      };
    },
    watchLeave(
      teamId: string,
      channelId: string,
      signal: AbortSignal,
      settle: () => void,
    ) {
      signal.throwIfAborted();
      const entry = { teamId, channelId, joined: false, signal, settle };
      departures.set(channelId, entry);
      signal.addEventListener(
        "abort",
        () => {
          if (departures.get(channelId) === entry) departures.delete(channelId);
        },
        { once: true },
      );
    },
    beginCatalog(teamId: string, publisher?: AbortSignal) {
      // A leave verifying its own catalog publishes to the workspace before it finishes.
      const waiting = [...departures.values()].filter(
        (entry) =>
          entry.teamId === teamId && entry.joined && entry.signal !== publisher,
      );
      return async (
        rows: TeamSidebar["data"]["channels"],
        readStored: () => Promise<TeamSidebar | null>,
      ) => {
        const joined = waiting.filter(
          (entry) =>
            departures.get(entry.channelId) === entry &&
            rows.some((row) => row.id === entry.channelId && !row.deleteAt),
        );
        if (!joined.length) return;
        // SQLite can accept a catalog while suppressing rows behind a newer departure.
        const stored = await readStored();
        for (const entry of joined) {
          if (
            departures.get(entry.channelId) === entry &&
            stored?.data.channels.some(
              (row) => row.id === entry.channelId && !row.deleteAt,
            )
          )
            entry.settle();
        }
      };
    },
  };
}
