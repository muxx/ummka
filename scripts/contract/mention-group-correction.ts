import { isDeepStrictEqual } from "node:util";
import { type Fields, object } from "./objects.ts";

// Both pinned WebApps send this filter when loading the signed-in user's groups.
// https://github.com/mattermost/mattermost/blob/v10.10.1/webapp/channels/src/components/team_controller/actions/index.ts#L36-L59
// https://github.com/mattermost/mattermost/blob/v12.1.0/webapp/channels/src/components/team_controller/actions/index.ts#L38-L59
export function correctGroupSearch(source: Fields, newer: Fields): Fields {
  const path = "/api/v4/groups";
  function parameters(operation: Fields): unknown[] {
    const list = operation.parameters;
    if (
      operation.operationId !== "GetGroups" ||
      !Array.isArray(list) ||
      list.some((item) => {
        const { name } = object(item, "GetGroups parameter");
        return typeof name !== "string" || name === "filter_has_member";
      })
    )
      throw Error("Review GetGroups parameters against the pinned sources");
    return list;
  }
  const existing = parameters(source);
  parameters(object(object(newer[path], path).get, "GetGroups"));
  return {
    ...source,
    parameters: [
      ...existing,
      {
        name: "filter_has_member",
        in: "query",
        description:
          "Only return groups with active membership for this user ID.",
        schema: { type: "string" },
      },
    ],
  };
}

// https://github.com/mattermost/mattermost/blob/v10.10.1/server/public/model/group.go#L27-L43
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/public/model/group.go
export function correctMentionGroup(source: Fields, newer: Fields): Fields {
  const models = object(
    object(newer.components, "components").schemas,
    "schemas",
  );
  for (const model of [source, object(models.Group, "Group")]) {
    const fields = object(model.properties, "Group properties");
    if (
      model.type !== "object" ||
      Object.hasOwn(model, "required") ||
      !isDeepStrictEqual(fields.remote_id, { type: "string" }) ||
      !isDeepStrictEqual(fields.name, { type: "string" }) ||
      Object.hasOwn(fields, "allow_reference") ||
      Object.hasOwn(fields, "member_count")
    )
      throw Error("Review Group against the pinned Mattermost sources");
  }
  return {
    ...source,
    required: ["allow_reference", "remote_id"],
    properties: {
      ...object(source.properties, "Group properties"),
      allow_reference: { type: "boolean" },
      remote_id: { type: "string", nullable: true },
      member_count: { type: "integer" },
    },
  };
}
