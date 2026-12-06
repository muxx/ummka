import { invoke } from "@tauri-apps/api/core";
import type { Configuration } from "../../vendor/mattermost/index.js";
import {
  closeKnownConversation,
  readKnownConversationVisibility,
  reopenKnownConversation,
} from "./known-conversation-visibility.ts";
import type { TeamSidebar } from "./team-sidebar.ts";

type Observation = "closed" | "open";
type Address = { rid: number; teamId: string; channelId: string };
type WriteStart =
  | { kind: "busy" }
  | { kind: "alreadyShown" }
  | {
      kind: "reserved";
      reservation: number;
      version: string;
      needsVerification: boolean;
    };

export class ConversationVisibilityError extends Error {
  constructor(
    readonly kind: "busy" | "notStored" | "unverified" | "changed",
    readonly rechecked: boolean,
    readonly observed?: Observation,
    cause?: unknown,
  ) {
    super("The conversation visibility could not be applied as requested.", {
      cause,
    });
  }
}

export function storedConversationVisibility(
  config: Configuration,
  userId: string,
  rid: number,
  readSidebar: (teamId: string) => Promise<TeamSidebar | null>,
) {
  async function apply(
    address: Address,
    expected: string,
    observed: Observation,
    signal: AbortSignal,
    publication: {
      rechecked: boolean;
      standaloneRead?: boolean;
      reservation?: number;
      openedAt?: number;
    },
  ) {
    signal.throwIfAborted();
    try {
      return await invoke<boolean>("store_conversation_visibility", {
        ...address,
        expected,
        reservation: publication.reservation,
        observation: {
          shown: observed === "open",
          openedAt: publication.openedAt,
          standaloneRead: publication.standaloneRead,
        },
      });
    } catch (error) {
      signal.throwIfAborted();
      throw new ConversationVisibilityError(
        "notStored",
        publication.rechecked,
        observed,
        error,
      );
    }
  }

  async function verify(
    address: Address,
    signal: AbortSignal,
    acknowledgedWrite?: { reservation: number; openedAt?: number },
  ) {
    signal.throwIfAborted();
    const [snapshot, sidebar] = await Promise.all([
      invoke<{ version: string } | null>(
        "read_conversation_visibility_version",
        address,
      ),
      readSidebar(address.teamId),
    ]);
    signal.throwIfAborted();
    if (!snapshot || !sidebar)
      throw TypeError("Expected a known direct or group conversation.");
    const observed = await readKnownConversationVisibility(
      config,
      userId,
      address.channelId,
      sidebar.data,
      signal,
    );
    if (
      !(await apply(address, snapshot.version, observed, signal, {
        rechecked: true,
        standaloneRead: acknowledgedWrite === undefined,
        reservation: acknowledgedWrite?.reservation,
        openedAt: acknowledgedWrite?.openedAt,
      }))
    )
      throw new ConversationVisibilityError("unverified", true);
    return observed;
  }

  async function change(
    teamId: string,
    channelId: string,
    desired: Observation,
    signal: AbortSignal,
    beforeWrite?: () => Promise<void>,
  ) {
    signal.throwIfAborted();
    const address = { rid, teamId, channelId };
    const sidebar = await readSidebar(teamId);
    signal.throwIfAborted();
    if (!sidebar)
      throw TypeError("Expected a known direct or group conversation.");
    const start = await invoke<WriteStart | null>(
      "begin_conversation_visibility_write",
      {
        ...address,
        desired: desired === "open",
      },
    );
    if (start?.kind !== "reserved") {
      signal.throwIfAborted();
      if (start?.kind === "alreadyShown") return "alreadyShown" as const;
      if (start?.kind === "busy")
        throw new ConversationVisibilityError("busy", false);
      throw TypeError("Expected a known direct or group conversation.");
    }
    const { reservation, version, needsVerification } = start;
    try {
      if (beforeWrite) await beforeWrite();
      signal.throwIfAborted();
      const openedAt = desired === "open" ? Date.now() : undefined;
      if (openedAt !== undefined)
        await reopenKnownConversation(
          config,
          userId,
          channelId,
          sidebar.data,
          null,
          signal,
          openedAt,
        );
      else
        await closeKnownConversation(
          config,
          userId,
          channelId,
          sidebar.data,
          signal,
        );
      const verifyPreviousWrite = desired === "open" && needsVerification;
      const applied = await apply(address, version, desired, signal, {
        rechecked: false,
        reservation: verifyPreviousWrite ? undefined : reservation,
        openedAt,
      });
      if (applied && !verifyPreviousWrite) return "confirmed" as const;
      let observed: Observation;
      try {
        observed = await verify(address, signal, { reservation, openedAt });
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof ConversationVisibilityError) throw error;
        throw new ConversationVisibilityError(
          "unverified",
          true,
          undefined,
          error,
        );
      }
      if (observed !== desired)
        throw new ConversationVisibilityError("changed", true, observed);
      return "confirmed" as const;
    } finally {
      await invoke("end_conversation_visibility_write", { rid, reservation });
    }
  }

  return {
    read: (teamId: string, channelId: string, signal: AbortSignal) =>
      verify({ rid, teamId, channelId }, signal),
    change,
  };
}
