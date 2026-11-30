import { isDeepStrictEqual } from "node:util";
import { type Fields, object } from "./objects.ts";

const post = { $ref: "#/components/schemas/ScheduledPost" };
const posts = { type: "array", items: post };

const contentFields = [
  "channel_id",
  "root_id",
  "message",
  "file_ids",
  "props",
  "metadata",
  "priority",
  "type",
  "scheduled_at",
  "repeat_type",
  "repeat_timezone",
];

function members(source: Fields, name: string) {
  const schemas = object(
    object(source.components, "components").schemas,
    "schemas",
  );
  return object(object(schemas[name], name).properties, name);
}

// ScheduledPost embeds Draft. The request accepts editable content; PUT must
// also echo CreateAt and UserId for Draft.BaseIsValid before the server
// restores the stored immutable fields. On create, PreSave generates an ID
// only when it is empty. The handler assigns UserId and sanitizes CreateAt.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/public/model/scheduled_post.go
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/public/model/scheduled_post.go
export function scheduledPostSchema(
  name: string,
  baseline: Fields,
  next: Fields,
) {
  const old = members(baseline, "ScheduledPost");
  const { repeat_type, repeat_timezone, ...shared } = members(
    next,
    "ScheduledPost",
  );
  const draft = members(next, "Draft");
  if (
    !isDeepStrictEqual(old, shared) ||
    object(repeat_type, "repeat_type").type !== "string" ||
    object(repeat_timezone, "repeat_timezone").type !== "string"
  )
    throw Error("Review the pinned ScheduledPost models");

  // Preserve nested wire metadata and props on edit, including keys added by a
  // newer server. The post-display metadata model only selects rendered fields.
  const bag = { type: "object", additionalProperties: true };
  const properties: Fields = {
    ...old,
    delete_at: draft.delete_at,
    type: draft.type,
    props: { ...bag, nullable: true },
    metadata: bag,
    priority: bag,
    repeat_type,
    repeat_timezone,
  };
  if (name === "ScheduledPost")
    return {
      type: "object",
      required: [
        "id",
        "user_id",
        "channel_id",
        "root_id",
        "message",
        "create_at",
        "update_at",
        "delete_at",
        "scheduled_at",
        "processed_at",
        "error_code",
        "props",
      ],
      properties,
    };

  const editing = name === "UpdateScheduledPostRequest";
  const identity = editing ? ["user_id", "create_at"] : [];
  return {
    type: "object",
    required: [
      ...(editing ? ["id", ...identity] : []),
      "channel_id",
      "message",
      "scheduled_at",
    ],
    properties: Object.fromEntries(
      ["id", ...identity, ...contentFields].map((key) => [
        key,
        properties[key],
      ]),
    ),
  };
}

export const scheduledPostModels = new Set([
  "ScheduledPost",
  "CreateScheduledPostRequest",
  "UpdateScheduledPostRequest",
]);

function parsedBody(operation: Fields, id: string) {
  const body = object(operation.requestBody, id);
  return object(object(body.content, id)["application/json"], id);
}

// GET always returns arrays (the app turns a nil store slice into []).
// POST, PUT and DELETE encode one object and return 201 on both pins.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/scheduled_post.go
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/scheduled_post.go
export function correctScheduledPost(
  id: string,
  source: Fields,
  newer: Fields,
) {
  const comparable = structuredClone(newer);
  const create = id === "CreateScheduledPost";
  const update = id === "UpdateScheduledPost";
  if (create || update) {
    const schema = object(parsedBody(comparable, id).schema, id);
    const fields = object(schema.properties, id);
    for (const key of ["repeat_type", "repeat_timezone"]) {
      if (object(fields[key], key).type !== "string")
        throw Error(`Review the pinned ${id} recurrence fields`);
      delete fields[key];
    }
  }
  if (!isDeepStrictEqual(source, comparable))
    throw Error(`Review the pinned operation ${id}`);

  const operation = structuredClone(source);
  const responses = object(operation.responses, id);
  const ok = object(responses["200"], id);
  const json = object(object(ok.content, id)["application/json"], id);
  if (id === "GetUserScheduledPosts") {
    if (
      !isDeepStrictEqual(json.schema, {
        type: "object",
        additionalProperties: posts,
      }) ||
      !Array.isArray(operation.parameters) ||
      !isDeepStrictEqual(
        operation.parameters.map(({ name, in: place }) => [name, place]),
        [["includeDirectChannels", "query"]],
      )
    )
      throw Error(`Review the pinned operation ${id} list schema`);
    operation.parameters.unshift({
      name: "team_id",
      in: "path",
      required: true,
      schema: { type: "string" },
    });
    operation["x-array-map-response-model"] = "ScheduledPost";
    return operation;
  }
  if (!isDeepStrictEqual(json.schema, { type: "object", items: post }))
    throw Error(`Review the pinned operation ${id} mutation schema`);
  json.schema = post;
  responses["201"] = ok;
  delete responses["200"];
  if (!create) responses["404"] = { $ref: "#/components/responses/NotFound" };

  if (create || update) {
    object(operation.requestBody, id).required = true;
    parsedBody(operation, id).schema = {
      $ref: `#/components/schemas/${id}Request`,
    };
  }
  const parameters = operation.parameters ?? [];
  if (!Array.isArray(parameters))
    throw Error(`Review the pinned operation ${id} parameters`);
  // Both handlers forward this to the websocket's originating-connection filter.
  operation.parameters = [
    ...parameters,
    { name: "Connection-Id", in: "header", schema: { type: "string" } },
  ];
  return operation;
}
