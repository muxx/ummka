import { isDeepStrictEqual } from "node:util";
import { type Fields, object } from "./objects.ts";

// Both handlers encode the result without setting a different status.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/channel.go#L1197-L1232
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/channel.go#L1734-L1770
export function correctTeamChannelSearch(source: Fields, newer: Fields) {
  const id = "SearchChannels";
  const responses = object(source.responses, id);
  const { "201": success, ...errors } = responses;
  if (
    source.operationId !== id ||
    !isDeepStrictEqual(source, newer) ||
    !success ||
    Object.hasOwn(responses, "200")
  )
    throw Error("Review the pinned team channel search contract");
  return { ...source, responses: { "200": success, ...errors } };
}
