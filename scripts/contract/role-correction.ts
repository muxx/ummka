import { type Fields, object } from "./objects.ts";

// Both servers serialize delete_at on each role returned by /roles/names,
// and RolesGrantPermission ignores deleted roles.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/public/model/role.go
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/public/model/role.go#L424-L436
export function correctRoleDeleteAt(source: Fields, newer: Fields): Fields {
  const next = object(
    object(object(newer.components, "components").schemas, "schemas").Role,
    "Role",
  );
  const properties = object(source.properties, "Role properties");
  if (
    Object.hasOwn(properties, "delete_at") ||
    Object.hasOwn(object(next.properties, "newer Role properties"), "delete_at")
  )
    throw Error(
      "Review the role deletion timestamp against both pinned sources.",
    );
  return {
    ...source,
    properties: {
      ...properties,
      delete_at: {
        type: "integer",
        format: "int64",
        description:
          "Deletion time in Unix milliseconds, or zero while the role is active.",
      },
    },
  };
}
