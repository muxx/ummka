import {
  type Configuration,
  type PatchUserRequestLocaleEnum,
  ResponseError,
  type User,
  UsersApi,
} from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";

function observedLanguage(profile: User, userId: string) {
  const { id, locale, updateAt } = profile;
  if (
    id !== userId ||
    typeof locale !== "string" ||
    (locale !== "" && !/^[a-z][a-z0-9_-]{0,34}$/iu.test(locale)) ||
    !Number.isSafeInteger(updateAt) ||
    updateAt === undefined ||
    updateAt <= 0
  )
    throw TypeError("Invalid Mattermost account language.");
  return { locale, profileUpdatedAt: updateAt };
}

export async function readAccountDisplayLanguage(
  config: Configuration,
  userId: string,
  signal: AbortSignal,
) {
  try {
    const profile = await new UsersApi(config).getUser(
      { userId: "me" },
      { signal },
    );
    signal.throwIfAborted();
    return observedLanguage(profile, userId);
  } catch (error) {
    if (error instanceof ResponseError) await releaseErrorBody(error);
    throw error;
  }
}

export async function patchAccountDisplayLanguage(
  config: Configuration,
  userId: string,
  locale: PatchUserRequestLocaleEnum,
  signal: AbortSignal,
) {
  try {
    const profile = await new UsersApi(config).patchUser(
      { userId: "me", patchUserRequest: { locale } },
      { signal },
    );
    signal.throwIfAborted();
    const observed = observedLanguage(profile, userId);
    if (observed.locale !== locale)
      throw TypeError("Mattermost did not confirm the requested language.");
    return observed;
  } catch (error) {
    if (error instanceof ResponseError) await releaseErrorBody(error);
    throw error;
  }
}
