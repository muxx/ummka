import {
  type Configuration,
  ResponseError,
  TeamsApi,
} from "../../vendor/mattermost/index.js";
import { readMattermostPng } from "./mattermost-png.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";

export type TeamImageIdentity = {
  id: string;
  lastTeamIconUpdate?: number | null;
};

export async function readTeamImage(
  config: Configuration,
  { id, lastTeamIconUpdate }: TeamImageIdentity,
  signal?: AbortSignal,
): Promise<Blob | null> {
  signal?.throwIfAborted();
  if (!isMattermostId(id))
    throw new TypeError("Invalid Mattermost team icon identity.");
  if (lastTeamIconUpdate == null || lastTeamIconUpdate === 0) return null;
  if (!isMattermostTime(lastTeamIconUpdate, 1))
    throw new TypeError("Invalid Mattermost team icon version.");

  let raw: Response | undefined;
  try {
    ({ raw } = await new TeamsApi(config).getTeamIconRaw(
      { teamId: id, u: lastTeamIconUpdate },
      { signal },
    ));
    signal?.throwIfAborted();
    // The query changes the cache key. ETag gives the server version of the response.
    if (
      raw.status === 200 &&
      raw.headers.get("etag") !== String(lastTeamIconUpdate)
    )
      throw new TypeError("Mattermost team icon version changed.");
    const image = await readMattermostPng(raw, "team icon", signal);
    signal?.throwIfAborted();
    return image;
  } catch (error) {
    const response =
      raw ?? (error instanceof ResponseError ? error.response : undefined);
    if (response?.body && !response.bodyUsed)
      void response.body.cancel().catch(() => {});
    signal?.throwIfAborted();
    throw error;
  }
}
