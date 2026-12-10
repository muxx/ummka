import { invoke } from "@tauri-apps/api/core";
import { ResponseError, type TeamsApi } from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import { readClientObject } from "./installation-profile.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";
import { mutationFailure } from "./mutation-error.ts";

type TeamIconSelection = {
  kind:
    | "applied"
    | "cancelled"
    | "refused"
    | "tooLarge"
    | "unauthorized"
    | "unavailable"
    | "unconfirmed"
    | "unsupportedImage";
};

export async function chooseTeamIcon(
  connection: number,
  teamId: string,
  maxFileBytes: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (!isMattermostId(teamId))
    throw new TypeError("Invalid Mattermost team ID.");
  const exchange = await invoke<number>("prepare_rest_request", {
    connection,
  }).catch((error: unknown) => {
    signal.throwIfAborted();
    throw error;
  });
  const address = { connection, exchange };
  let release: Promise<void> | undefined;
  function cancel() {
    release ??= invoke<void>("cancel_rest_request", address).catch(
      (error: unknown) => {
        if (error !== "unknown_exchange" && error !== "unknown_connection")
          throw error;
      },
    );
    return release;
  }
  function onAbort() {
    void cancel().catch(() => {});
  }
  signal.addEventListener("abort", onAbort, { once: true });
  let completed = false;
  try {
    signal.throwIfAborted();
    const result = await invoke<TeamIconSelection>("choose_team_icon", {
      ...address,
      teamId,
      maxFileBytes,
    });
    completed = true;
    signal.throwIfAborted();
    return result;
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener("abort", onAbort);
    if (!completed || release) await cancel();
  }
}

export async function readTeamIconVersion(
  teams: TeamsApi,
  teamId: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (!isMattermostId(teamId))
    throw new TypeError("Invalid Mattermost team ID.");
  try {
    const reply = await teams.getTeamRaw({ teamId }, { signal });
    if (reply.raw.status !== 200) {
      await reply.raw.body?.cancel();
      throw new TypeError("Mattermost did not confirm the requested team.");
    }
    const {
      id,
      delete_at: deleted,
      last_team_icon_update: version = 0,
    } = await readClientObject(reply);
    signal.throwIfAborted();
    if (
      id !== teamId ||
      !isMattermostTime(deleted, 0) ||
      !isMattermostTime(version, 0)
    )
      throw new TypeError("Unexpected Mattermost team icon version.");
    return deleted > 0 ? null : version;
  } catch (error) {
    if (error instanceof ResponseError && error !== signal.reason)
      await releaseErrorBody(error);
    signal.throwIfAborted();
    throw error;
  }
}

export async function removeTeamIcon(
  teams: TeamsApi,
  teamId: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (!isMattermostId(teamId))
    throw new TypeError("Invalid Mattermost team ID.");
  try {
    const reply = await teams.removeTeamIconRaw({ teamId }, { signal });
    if (reply.raw.status !== 200) {
      await reply.raw.body?.cancel();
      return { kind: "unconfirmed" } as const;
    }
    const receipt = await reply.value();
    signal.throwIfAborted();
    return receipt?.status === "OK"
      ? ({ kind: "applied" } as const)
      : ({ kind: "unconfirmed" } as const);
  } catch (error) {
    signal.throwIfAborted();
    const result = await mutationFailure(error);
    signal.throwIfAborted();
    if (result.kind !== "refused") return result;
    const { status, code } = result.refusal;
    // Permission and team lookup failures precede the icon write.
    return status === 403 ||
      (status === 400 &&
        code === "api.team.remove_team_icon.get_team.app_error")
      ? result
      : ({ kind: "unconfirmed" } as const);
  }
}
