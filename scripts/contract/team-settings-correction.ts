import { isDeepStrictEqual } from "node:util";
import { type Fields, object } from "./objects.ts";

// Both supported servers accept allowed_domains, which the OpenAPI omits.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/team.go#L222-L271
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/team.go#L425-L477
export function correctTeamSettingsPatch(source: Fields, newer: Fields) {
  const path = "/api/v4/teams/{team_id}/patch";
  const operation = "PatchTeam";
  const reference = object(object(newer[path], path).put, operation);
  const result = structuredClone(source);
  const body = object(result.requestBody, operation);
  const media = object(
    object(body.content, operation)["application/json"],
    operation,
  );
  const schema = object(media.schema, operation);
  const fields = object(schema.properties, operation);
  if (
    source.operationId !== operation ||
    !isDeepStrictEqual(source, reference) ||
    body.required !== true ||
    schema.type !== "object" ||
    !isDeepStrictEqual(fields.display_name, { type: "string" }) ||
    !isDeepStrictEqual(fields.description, { type: "string" }) ||
    !isDeepStrictEqual(fields.allow_open_invite, { type: "boolean" }) ||
    Object.hasOwn(fields, "allowed_domains")
  )
    throw Error("Review the pinned PatchTeam contract on both servers");

  result.description =
    "Applies the supplied team profile or access settings. Requires the `manage_team` permission for the team. Changing open invitations or allowed domains also requires `invite_user`.";
  body.description = "Changes to the team profile or access settings.";
  media.schema = {
    type: "object",
    additionalProperties: false,
    minProperties: 1,
    "x-typescript-fetch-nonempty-object": true,
    "x-typescript-fetch-wire-type":
      "{ display_name: string | undefined; description: string | undefined; allow_open_invite: boolean | undefined; allowed_domains: string | undefined }",
    properties: {
      display_name: { type: "string", minLength: 1, maxLength: 64 },
      description: {
        type: "string",
        description:
          "At most 255 UTF-8 bytes. An empty string clears the description.",
      },
      allow_open_invite: {
        type: "boolean",
        description:
          "Every accepted explicit false regenerates the invite code, including for a team that is already closed. Omit this field when changing only allowed domains.",
      },
      allowed_domains: {
        type: "string",
        description:
          "Comma-separated domains. An empty string clears the restriction.",
      },
    },
  };
  const responses = object(result.responses, operation);
  responses["404"] = { $ref: "#/components/responses/NotFound" };
  responses["500"] = { $ref: "#/components/responses/InternalServerError" };
  return result;
}
