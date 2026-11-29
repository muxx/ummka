import { isDeepStrictEqual } from "node:util";
import { type Fields, object } from "./objects.ts";

const version = { type: "integer", format: "int64" };

// Both server models omit the zero revision, and both pinned schemas omit the field.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/public/model/team.go#L26-L41
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/public/model/team.go#L26-L41
export function correctTeamIconVersion(source: Fields, newer: Fields): Fields {
  const components = object(newer.components, "components");
  const reference = object(object(components.schemas, "schemas").Team, "Team");
  const properties = object(source.properties, "Team properties");
  if (
    source.type !== "object" ||
    !isDeepStrictEqual(source, reference) ||
    Object.hasOwn(properties, "last_team_icon_update")
  )
    throw Error(
      "Review Team.last_team_icon_update against both pinned sources",
    );
  return {
    ...source,
    properties: { ...properties, last_team_icon_update: version },
  };
}

// The handlers return PNG. The official clients use the optional version in `_`.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/team.go#L1678-L1714
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/team.go#L1939-L1975
// https://github.com/mattermost/mattermost/blob/v10.10.1/webapp/platform/client/src/client4.ts#L1518-L1525
// https://github.com/mattermost/mattermost/blob/v12.1.0/webapp/platform/client/src/client4.ts#L1716-L1723
export function correctTeamIcon(source: Fields, newer: Fields): Fields {
  const responses = object(source.responses, "GetTeamIcon responses");
  const success = object(responses["200"], "GetTeamIcon success");
  const parameters = source.parameters;
  if (
    source.operationId !== "GetTeamIcon" ||
    !isDeepStrictEqual(source, newer) ||
    !isDeepStrictEqual(success, {
      description: "Team icon retrieval successful",
    }) ||
    !Array.isArray(parameters) ||
    !isDeepStrictEqual(parameters, [
      {
        name: "team_id",
        in: "path",
        description: "Team GUID",
        required: true,
        schema: { type: "string" },
      },
    ])
  )
    throw Error("Review GetTeamIcon against both pinned sources");
  return {
    ...source,
    parameters: [
      ...parameters,
      { name: "_", in: "query", required: false, schema: version },
    ],
    responses: {
      ...responses,
      "200": {
        ...success,
        content: {
          "image/png": { schema: { type: "string", format: "binary" } },
        },
      },
    },
  };
}
