import type { User } from "../../vendor/mattermost/index.js";

export function selectedProfileTimezone({ timezone }: User) {
  return timezone?.useAutomaticTimezone === "true"
    ? timezone.automaticTimezone
    : timezone?.manualTimezone;
}

export function visibleProfileTimezone(user: User) {
  const selected = selectedProfileTimezone(user);
  // Modern Intl also accepts numeric UTC offsets. Profiles name an IANA zone.
  if (typeof selected !== "string" || !selected || /^[+-]/u.test(selected))
    return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: selected });
    return selected;
  } catch (error) {
    if (error instanceof RangeError) return undefined;
    throw error;
  }
}
