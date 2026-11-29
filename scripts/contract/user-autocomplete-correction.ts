import { isDeepStrictEqual } from "node:util";
import { type Fields, object } from "./objects.ts";

export const userAutocompletePath = "/api/v4/users/autocomplete";

// Both pinned OpenAPI files give these parameters the wrong names. The
// handlers ignore those keys and run a global search if neither is present.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/user.go#L1154-L1228
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/user.go#L1387-L1468
export function correctUserAutocomplete(source: Fields, newer: Fields) {
  for (const operation of [source, newer]) {
    if (
      operation.operationId !== "AutocompleteUsers" ||
      !Array.isArray(operation.parameters) ||
      !isDeepStrictEqual(
        operation.parameters.map((value) => {
          const p = object(value, "AutocompleteUsers parameter");
          return [p.name, p.in, p.required, p.schema];
        }),
        [
          ["team_id", "query", undefined, { type: "string" }],
          ["channel_id", "query", undefined, { type: "string" }],
          ["name", "query", true, { type: "string" }],
          ["limit", "query", undefined, { type: "integer", default: 100 }],
        ],
      )
    )
      throw Error(
        "Review AutocompleteUsers scope against both pinned Mattermost handlers",
      );
  }
  if (!isDeepStrictEqual(source, newer))
    throw Error(
      "Review the AutocompleteUsers response against both pinned sources",
    );
  return {
    ...source,
    description:
      "Autocomplete users in a channel and users elsewhere in its selected workspace team. Requires an active session, view_team and read_channel.",
    parameters: [
      {
        name: "in_team",
        in: "query",
        required: true,
        schema: { type: "string" },
      },
      {
        name: "in_channel",
        in: "query",
        required: true,
        schema: { type: "string" },
      },
      { name: "name", in: "query", required: true, schema: { type: "string" } },
      {
        name: "limit",
        in: "query",
        required: true,
        schema: { type: "integer" },
      },
    ],
  };
}

// Search initializes the matching slice even when empty; the second bucket
// is omitted when empty. Keep both server orderings in the generated arrays.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/store/sqlstore/user_store.go#L1698-L1707
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/store/sqlstore/user_store.go#L1810-L1819
export function correctUserAutocompleteModel(source: Fields, newer: Fields) {
  const result = object(source.properties, "UserAutocomplete fields");
  const names = ["users", "out_of_channel"];
  if (
    source.type !== "object" ||
    Object.hasOwn(source, "required") ||
    !isDeepStrictEqual(source, newer) ||
    !isDeepStrictEqual(Object.keys(result), names) ||
    names.some((name) => {
      const list = object(result[name], name);
      return (
        list.type !== "array" ||
        !isDeepStrictEqual(list.items, { $ref: "#/components/schemas/User" })
      );
    })
  )
    throw Error(
      "Review UserAutocomplete buckets against both pinned server models",
    );
  return { ...source, required: ["users"] };
}
