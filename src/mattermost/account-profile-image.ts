import { type Configuration, UsersApi } from "../../vendor/mattermost/index.js";
import { readMattermostPng } from "./mattermost-png.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";

export type ProfileImageIdentity = {
  id: string;
  lastPictureUpdate?: number | null;
};

export async function readProfileImage(
  config: Configuration,
  { id, lastPictureUpdate }: ProfileImageIdentity,
  signal?: AbortSignal,
): Promise<Blob> {
  signal?.throwIfAborted();
  if (
    !isMattermostId(id) ||
    (lastPictureUpdate != null &&
      !isMattermostTime(lastPictureUpdate, Number.MIN_SAFE_INTEGER))
  )
    throw new TypeError("Invalid Mattermost profile image identity.");
  try {
    const { raw } = await new UsersApi(config).getProfileImageRaw(
      { userId: id, u: lastPictureUpdate || undefined },
      { signal },
    );
    const image = await readMattermostPng(raw, "profile image", signal);
    signal?.throwIfAborted();
    return image;
  } catch (error) {
    // WebViews can report a different stream error for the same cancelled request.
    signal?.throwIfAborted();
    throw error;
  }
}
