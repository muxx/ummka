import { isDeepStrictEqual } from "node:util";
import { type Fields, object } from "./objects.ts";

// Both server models include the channel and omit the remote ID when unset.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/public/model/post_acknowledgement.go#L7-L13
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/public/model/post_acknowledgement.go#L7-L13
export function correctPostAcknowledgement(source: Fields, newer: Fields) {
  const schemas = object(
    object(newer.components, "components").schemas,
    "schemas",
  );
  const properties = object(source.properties, "PostAcknowledgement");
  if (
    !isDeepStrictEqual(source, schemas.PostAcknowledgement) ||
    Object.hasOwn(properties, "channel_id") ||
    Object.hasOwn(properties, "remote_id")
  )
    throw Error("Review PostAcknowledgement against both pinned server models");
  return {
    ...source,
    properties: {
      ...properties,
      channel_id: { type: "string" },
      remote_id: { type: "string" },
    },
  };
}
