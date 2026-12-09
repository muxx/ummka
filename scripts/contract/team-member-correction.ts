import { isDeepStrictEqual } from "node:util";
import { type Fields, object } from "./objects.ts";

// Both servers compare the body team ID with the path and validate the body user ID.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/team.go#L719-L740
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/team.go#L972-L991
export function correctTeamMemberRequest(
  source: Fields,
  newer: Fields,
): Fields {
  const path = "/api/v4/teams/{team_id}/members";
  const id = "AddTeamMember";
  const reference = object(object(newer[path], path).post, id);
  const result = structuredClone(source);
  const body = object(result.requestBody, id);
  const media = object(object(body.content, id)["application/json"], id);
  const schema = object(media.schema, id);
  if (
    source.operationId !== id ||
    reference.operationId !== id ||
    !isDeepStrictEqual(source.requestBody, reference.requestBody) ||
    body.required !== true ||
    !isDeepStrictEqual(schema, {
      type: "object",
      properties: { team_id: { type: "string" }, user_id: { type: "string" } },
    })
  )
    throw Error("Review the pinned AddTeamMember request on both servers");
  schema.required = ["team_id", "user_id"];
  return result;
}

// Both pinned handlers accept a batch of up to 256 and return per-user results
// when graceful is present. Use that single mode in the client contract.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/team.go#L860-L980
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/team.go#L1127-L1259
export function correctTeamMemberAddition(source: Fields, newer: Fields) {
  const path = "/api/v4/teams/{team_id}/members/batch";
  const id = "AddTeamMembers";
  const reference = object(object(newer[path], path).post, id);
  const result = structuredClone(source);
  const body = object(result.requestBody, id);
  const content = object(body.content, id);
  const media = object(content["application/json"], id);
  const response = object(object(result.responses, id)["201"], id);
  const responseMedia = object(
    object(response.content, id)["application/json"],
    id,
  );
  const parameters = result.parameters;
  const teamMember = { $ref: "#/components/schemas/TeamMember" };
  const members = { type: "array", items: teamMember };
  if (
    source.operationId !== id ||
    reference.operationId !== id ||
    !isDeepStrictEqual(source.parameters, reference.parameters) ||
    !isDeepStrictEqual(source.requestBody, reference.requestBody) ||
    !isDeepStrictEqual(source.responses, reference.responses) ||
    body.required !== true ||
    !isDeepStrictEqual(media.schema, members) ||
    !isDeepStrictEqual(responseMedia.schema, members) ||
    !Array.isArray(parameters)
  )
    throw Error("Review the pinned AddTeamMembers contract on both servers");
  const graceful = parameters
    .map((item) => object(item, id))
    .find((item) => item.name === "graceful");
  if (
    graceful?.in !== "query" ||
    !isDeepStrictEqual(graceful.schema, { type: "boolean" })
  )
    throw Error("Review the graceful team member addition parameter");
  graceful.required = true;
  graceful.schema = { type: "boolean", enum: [true] };
  graceful["x-typescript-boolean-literal"] = "true";
  media.schema = {
    type: "array",
    minItems: 1,
    maxItems: 256,
    items: { $ref: "#/components/schemas/AddTeamMemberRequest" },
  };
  responseMedia.schema = {
    type: "array",
    items: { $ref: "#/components/schemas/TeamMemberWithError" },
  };
  result["x-typescript-fetch-enforce-body-min-items"] = true;
  return result;
}

export const teamMemberAdditionRequest = {
  type: "object",
  required: ["team_id", "user_id"],
  properties: { team_id: { type: "string" }, user_id: { type: "string" } },
};

export function nullableReceiptField(model: "TeamMember" | "AppError") {
  return {
    oneOf: [
      { $ref: `#/components/schemas/${model}` },
      { type: "object", nullable: true, enum: [null] },
    ],
  };
}

// https://github.com/mattermost/mattermost/blob/v10.10.1/server/public/model/team_member.go#L65-L69
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/public/model/team_member.go#L65-L69
export const teamMemberAdditionResult = {
  type: "object",
  required: ["user_id", "member", "error"],
  properties: {
    user_id: { type: "string" },
    member: nullableReceiptField("TeamMember"),
    error: nullableReceiptField("AppError"),
  },
};

// The pinned API tests reject an empty list and return only existing memberships.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/team_test.go#L2442-L2463
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/team_test.go#L2952-L2973
export function correctTeamMemberBatch(source: Fields, newer: Fields): Fields {
  const path = "/api/v4/teams/{team_id}/members/ids";
  const id = "GetTeamMembersByIds";
  const reference = object(object(newer[path], path).post, id);
  const result = structuredClone(source);
  const body = object(result.requestBody, id);
  const media = object(object(body.content, id)["application/json"], id);
  const schema = object(media.schema, id);
  if (
    source.operationId !== id ||
    reference.operationId !== id ||
    !isDeepStrictEqual(source.requestBody, reference.requestBody) ||
    body.required !== true ||
    !isDeepStrictEqual(schema, { type: "array", items: { type: "string" } })
  )
    throw Error(
      "Review the pinned GetTeamMembersByIds request on both servers",
    );
  schema.minItems = 1;
  result["x-typescript-fetch-enforce-body-min-items"] = true;
  return result;
}

// Both handlers decode SchemeRoles and reject scheme_guest=true on a team promotion.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/app/team.go#L479-L500
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/app/team.go#L480-L501
export function correctTeamMemberSchemeRolesRequest(
  source: Fields,
  newer: Fields,
): Fields {
  const path = "/api/v4/teams/{team_id}/members/{user_id}/schemeRoles";
  const id = "UpdateTeamMemberSchemeRoles";
  const reference = object(object(newer[path], path).put, id);
  const result = structuredClone(source);
  const body = object(result.requestBody, id);
  const media = object(object(body.content, id)["application/json"], id);
  const schema = object(media.schema, id);
  const properties = object(schema.properties, id);
  if (
    source.operationId !== id ||
    reference.operationId !== id ||
    !isDeepStrictEqual(source.requestBody, reference.requestBody) ||
    !isDeepStrictEqual(properties, {
      scheme_admin: { type: "boolean" },
      scheme_user: { type: "boolean" },
    })
  )
    throw Error("Review the pinned UpdateTeamMemberSchemeRoles request");
  schema["x-typescript-fetch-wire-type"] =
    "{ scheme_admin: boolean; scheme_user: true; scheme_guest?: false }";
  properties.scheme_admin = {
    type: "boolean",
    "x-typescript-fetch-not-enum-comparison":
      "typeof (value as Record<string, unknown>)['schemeAdmin'] !== 'boolean'",
  };
  properties.scheme_user = {
    type: "boolean",
    enum: [true],
    "x-typescript-boolean-literal": "true",
    "x-typescript-fetch-not-enum-comparison":
      "(value as Record<string, unknown>)['schemeUser'] !== true",
  };
  properties.scheme_guest = {
    type: "boolean",
    enum: [false],
    "x-typescript-boolean-literal": "false",
    "x-typescript-fetch-not-enum-comparison":
      "(value as Record<string, unknown>)['schemeGuest'] !== undefined && (value as Record<string, unknown>)['schemeGuest'] !== false",
  };
  return result;
}
