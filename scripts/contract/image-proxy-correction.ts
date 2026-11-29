import { isDeepStrictEqual } from "node:util";
import { type Fields, object } from "./objects.ts";

// Generate the SDK operation without adding it to the native REST allowlist.
export const imageProxyOperation = {
  file: "system.yaml",
  path: "/api/v4/image",
  method: "GET",
  id: "GetImageByUrl",
} as const;

export function correctImageProxy(source: Fields, newer: Fields): Fields {
  const { id } = imageProxyOperation;
  const operation = object(source.get, id);
  if (
    operation.operationId !== id ||
    Object.hasOwn(operation, "parameters") ||
    Object.hasOwn(source, "parameters") ||
    !isDeepStrictEqual(source, newer)
  )
    throw new Error(
      `Review the ${id} contract before applying the URL correction`,
    );

  // Both handlers read r.URL.Query().Get("url"), missing from both OpenAPI inputs.
  // https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/image.go#L13-L17
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/image.go#L13-L17
  return {
    ...operation,
    parameters: [
      { name: "url", in: "query", required: true, schema: { type: "string" } },
    ],
  };
}
