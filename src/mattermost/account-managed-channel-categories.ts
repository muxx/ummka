import {
  AppErrorFromJSON,
  ChannelsApi,
  type Configuration,
  ResponseError,
  SystemApi,
} from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import { readStringFields } from "./installation-profile.ts";
import { isMattermostId } from "./model-fields.ts";

type ManagedChannelCategories =
  | { kind: "unavailable"; teamId: string }
  | {
      kind: "available";
      teamId: string;
      assignments: ReadonlyMap<string, string>;
    };

const flag = "FeatureFlagManagedChannelCategories";

async function missingLicense(error: unknown, signal?: AbortSignal) {
  if (!(error instanceof ResponseError) || error.response.status !== 501)
    return false;
  let wire: unknown;
  try {
    wire = await error.response.clone().json();
  } catch {
    signal?.throwIfAborted();
    return false;
  }
  signal?.throwIfAborted();
  const cause = AppErrorFromJSON(wire);
  if (cause?.id !== "api.license_error" || cause.statusCode !== 501)
    return false;
  void releaseErrorBody(error);
  return true;
}

export async function readManagedChannelCategories(
  config: Configuration,
  teamId: string,
  signal?: AbortSignal,
): Promise<ManagedChannelCategories> {
  signal?.throwIfAborted();
  if (!isMattermostId(teamId)) throw TypeError("Invalid Mattermost team ID.");
  const options = { signal };
  const settings = await readStringFields(
    new SystemApi(config).getClientConfigRaw({ format: "old" }, options),
    [flag],
  );
  signal?.throwIfAborted();
  if (settings[flag] === undefined || settings[flag] === "false")
    return { kind: "unavailable", teamId };
  if (settings[flag] !== "true")
    throw TypeError("Invalid Mattermost managed category flag.");

  let wire: unknown;
  try {
    const response = await new ChannelsApi(config).getManagedCategoriesRaw(
      { teamId },
      options,
    );
    if (response.raw.status !== 200) {
      void response.raw.body?.cancel().catch(() => {});
      throw TypeError("Invalid Mattermost managed category response.");
    }
    wire = await response.value();
  } catch (error) {
    signal?.throwIfAborted();
    if (await missingLicense(error, signal))
      return { kind: "unavailable", teamId };
    throw error;
  }
  signal?.throwIfAborted();
  if (typeof wire !== "object" || wire === null || Array.isArray(wire))
    throw TypeError("Invalid Mattermost managed category map.");
  const assignments = new Map<string, string>();
  for (const [channelId, displayName] of Object.entries(wire)) {
    if (!isMattermostId(channelId) || typeof displayName !== "string")
      throw TypeError("Invalid Mattermost managed category assignment.");
    assignments.set(channelId, displayName);
  }
  return { kind: "available", teamId, assignments };
}
