import type { WorkspaceConnection } from "../channels/use-workspace-read.ts";
import type { MutationRefusal } from "../mattermost/mutation-error.ts";

export type OwnProfile = Awaited<
  ReturnType<WorkspaceConnection["readOwnProfileEditability"]>
>;
export type ConfirmedOwnProfile = Pick<
  OwnProfile,
  "username" | "values" | "updateAt"
>;
export type ProfileValues = OwnProfile["values"];
type Field = keyof ProfileValues;
export const profileFields = [
  "firstName",
  "lastName",
  "nickname",
  "position",
] as const satisfies readonly Field[];
export type ProfileField = (typeof profileFields)[number];
export type ProfilePatch = Partial<Record<ProfileField, string>>;

export function profileRefusal(refusal: MutationRefusal) {
  if (refusal.status !== 409) return "refusal";
  switch (refusal.code) {
    case "api.user.patch_user.login_provider_attribute_set.app_error":
      return "provider";
    case "api.user.patch_user.profile_field_locked.app_error":
      return "administrator";
    default:
      return "refusal";
  }
}

export function mayEditProfileField(profile: OwnProfile | null, field: Field) {
  const decision = profile?.editability[field];
  return decision === "editable" || decision === "indeterminate";
}

export function changedProfileFields(
  profile: OwnProfile | null,
  draft: ProfilePatch,
) {
  const changes: ProfilePatch = {};
  for (const field of profileFields) {
    const value = draft[field];
    if (
      value !== undefined &&
      value !== (profile?.values[field] ?? "") &&
      mayEditProfileField(profile, field)
    )
      changes[field] = value;
  }
  return changes;
}
