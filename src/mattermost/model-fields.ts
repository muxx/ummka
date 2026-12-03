import type { Preference } from "../../vendor/mattermost/index.js";

import { DirectoryValueError } from "./account-directory-error.ts";

const idPattern = /^[A-Za-z0-9]{26}$/u;
// Mattermost permits a hyphenated team name or a pair joined by "__".
const teamNamePattern =
  /^(?:[a-z0-9][a-z0-9-]*[a-z0-9]|[a-z0-9]+__[a-z0-9]+)$/u;
const reservedTeamPrefix =
  /^(?:admin|api|channel|claim|error|files|help|landing|login|mfa|oauth|plug|post|signup|boards|playbooks)/u;

export function isChannelsTeamName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 64 &&
    teamNamePattern.test(value) &&
    !reservedTeamPrefix.test(value) &&
    // The WebApp mounts this setup page before its team router.
    value !== "preparing-workspace"
  );
}

export function normalizedCategoryName(name: string) {
  return name.trim().toLocaleLowerCase("ru-RU").replaceAll("ё", "е");
}

export function isMattermostId(value: unknown): value is string {
  return (
    typeof value === "string" && value.length === 26 && idPattern.test(value)
  );
}

export function isMattermostEmojiName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 64 &&
    !/[^A-Za-z0-9_+-]/u.test(value)
  );
}

export function isMattermostTime(
  value: unknown,
  minimum: number,
): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= minimum
  );
}

export function assertAccountPreference(
  row: Preference,
  userId: string,
): asserts row is Required<Preference> {
  if (
    !row ||
    typeof row.category !== "string" ||
    typeof row.name !== "string" ||
    typeof row.value !== "string"
  ) {
    throw new DirectoryValueError(
      "preferences.fields",
      "Invalid Mattermost account preference.",
    );
  }
  if (row.userId !== userId)
    throw new DirectoryValueError(
      "preferences.owner",
      "Invalid Mattermost account preference owner.",
    );
}
