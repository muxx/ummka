import { isDeepStrictEqual } from "node:util";
import { type Fields, object } from "./objects.ts";

// The profile editor uses only the fields common to the team information form.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/team.go#L222-L271
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/team.go#L464-L498
export function correctTeamProfile(source: Fields, newer: Fields) {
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
    !isDeepStrictEqual(fields.description, { type: "string" })
  )
    throw Error("Review the pinned PatchTeam profile contract on both servers");

  result.description =
    "Updates the team display name or description. Omitted fields keep their values. Requires the `manage_team` permission for the team.";
  body.description = "Changes to the team display name or description.";
  media.schema = {
    type: "object",
    additionalProperties: false,
    minProperties: 1,
    "x-typescript-fetch-nonempty-string-object": true,
    "x-typescript-fetch-wire-type":
      "{ display_name: string | undefined; description: string | undefined }",
    properties: {
      display_name: { type: "string", minLength: 1, maxLength: 64 },
      description: {
        type: "string",
        description:
          "At most 255 UTF-8 bytes. An empty string clears the description.",
      },
    },
  };
  const responses = object(result.responses, operation);
  responses["404"] = { $ref: "#/components/responses/NotFound" };
  responses["500"] = { $ref: "#/components/responses/InternalServerError" };
  return result;
}
