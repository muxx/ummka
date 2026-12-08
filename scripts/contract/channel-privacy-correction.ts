import { type Fields, object } from "./objects.ts";

// Both pinned handlers accept only the two team channel types.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/channel.go#L266-L270
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/channel.go#L500-L504
export function correctChannelPrivacy(source: Fields, newer: Fields) {
  const path = "/api/v4/channels/{channel_id}/privacy";
  const id = "UpdateChannelPrivacy";
  const reference = object(object(newer[path], path).put, id);
  const result = structuredClone(source);
  const privacy = (operation: Fields) => {
    const body = object(operation.requestBody, id);
    const media = object(object(body.content, id)["application/json"], id);
    const schema = object(media.schema, id);
    return object(object(schema.properties, id).privacy, id);
  };
  for (const operation of [source, reference]) {
    const field = privacy(operation);
    if (
      operation.operationId !== id ||
      field.type !== "string" ||
      Object.hasOwn(field, "enum")
    )
      throw Error("Review channel privacy values against the pinned handlers");
  }
  privacy(result).enum = ["O", "P"];
  return result;
}
