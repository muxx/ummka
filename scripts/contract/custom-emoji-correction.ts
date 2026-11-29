import { isDeepStrictEqual } from "node:util";
import { type Fields, object } from "./objects.ts";

// Both servers serialize the six fields even when creator_id is empty or delete_at is zero.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/public/model/emoji.go#L19-L26
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/public/model/emoji.go#L19-L26
export function correctCustomEmoji(source: Fields, newer: Fields): Fields {
  const schemas = object(
    object(newer.components, "components").schemas,
    "schemas",
  );
  const text = { type: "string" };
  const time = { type: "integer", format: "int64" };
  const expected = {
    id: text,
    creator_id: text,
    name: text,
    create_at: time,
    update_at: time,
    delete_at: time,
  };
  for (const model of [source, object(schemas.Emoji, "Emoji")]) {
    const properties = Object.fromEntries(
      Object.entries(object(model.properties, "Emoji")).map(([name, field]) => {
        const { description: _description, ...shape } = object(field, name);
        return [name, shape];
      }),
    );
    if (
      model.type !== "object" ||
      Object.hasOwn(model, "required") ||
      !isDeepStrictEqual(properties, expected)
    )
      throw Error("Review Emoji against both pinned server models");
  }
  return { ...source, required: Object.keys(expected) };
}

export const customEmojiReadOps = new Set([
  "GetEmojiList",
  "SearchEmoji",
  "GetEmojiImage",
]);

// Both handlers encode the slice. Search decodes model.EmojiSearch.PrefixOnly
// as a boolean, and the image handler writes the stored raster bytes.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/emoji.go
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/emoji.go
export function correctCustomEmojiRead(source: Fields, newer: Fields): Fields {
  if (!isDeepStrictEqual(source, newer)) {
    throw Error("Review both pinned custom emoji operations");
  }
  if (source.operationId === "SearchEmoji") {
    const request = object(source.requestBody, "emoji search request");
    const content = object(request.content, "emoji search content");
    const json = object(content["application/json"], "emoji search JSON");
    const schema = object(json.schema, "emoji search schema");
    const properties = object(schema.properties, "emoji search properties");
    const prefix = object(properties.prefix_only, "emoji search prefix");
    if (prefix.type !== "string")
      throw Error("Review the pinned custom emoji search prefix");
    return {
      ...source,
      requestBody: {
        ...request,
        content: {
          "application/json": {
            ...json,
            schema: {
              ...schema,
              properties: {
                ...properties,
                prefix_only: { ...prefix, type: "boolean" },
              },
            },
          },
        },
      },
    };
  }

  const responses = object(source.responses, "custom emoji responses");
  const success = object(responses["200"], "custom emoji success");
  let content: Fields;
  if (source.operationId === "GetEmojiList") {
    const existing = object(success.content, "emoji list content");
    const schema = object(
      existing["application/json"],
      "emoji list JSON",
    ).schema;
    const item = { $ref: "#/components/schemas/Emoji" };
    if (!isDeepStrictEqual(schema, item))
      throw Error("Review the pinned custom emoji list response");
    content = {
      "application/json": { schema: { type: "array", items: item } },
    };
  } else {
    if (
      source.operationId !== "GetEmojiImage" ||
      Object.hasOwn(success, "content")
    )
      throw Error("Review the pinned custom emoji image response");
    content = { "image/*": { schema: { type: "string", format: "binary" } } };
  }
  return {
    ...source,
    responses: { ...responses, "200": { ...success, content } },
  };
}
