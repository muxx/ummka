import { isDeepStrictEqual } from "node:util";
import { type Fields, object } from "./objects.ts";

export const draftOperations = new Set([
  "GetDrafts",
  "UpsertDraft",
  "DeleteDraft",
  "DeleteDraftForThread",
]);

export const draftModelNames = new Set([
  "Draft",
  "DraftUpsertRequest",
  "PostPriority",
]);

const draft = { $ref: "#/components/schemas/Draft" };

export function draftSchema(name: string, baseline: Fields, newer: Fields) {
  const models = object(
    object(newer.components, "components").schemas,
    "schemas",
  );
  if (Object.hasOwn(baseline, name))
    throw Error(`Review the pinned draft schema ${name}`);
  const model = object(models[name], name);
  if (name !== "DraftUpsertRequest") return model;

  // Both WebApps send the draft's creation time. Draft.PreSave keeps it on the
  // first INSERT and always supplies the update time from the server clock.
  // https://github.com/mattermost/mattermost/blob/v10.10.1/server/public/model/draft.go#L86-L96
  // https://github.com/mattermost/mattermost/blob/v12.1.0/server/public/model/draft.go#L87-L97
  // https://github.com/mattermost/mattermost/blob/v10.10.1/webapp/channels/src/actions/views/drafts.ts#L119-L135
  // https://github.com/mattermost/mattermost/blob/v12.1.0/webapp/channels/src/actions/views/drafts.ts#L119-L135
  const fields = object(model.properties, name);
  const draft = object(object(models.Draft, "Draft").properties, "Draft");
  const createAt = draft.create_at;
  if (
    !isDeepStrictEqual(createAt, { type: "integer", format: "int64" }) ||
    ["create_at", "update_at"].some((field) => Object.hasOwn(fields, field))
  )
    throw Error("Review the pinned draft upsert timestamps");
  return { ...model, properties: { ...fields, create_at: createAt } };
}

// Both handlers write 201 with a draft or JSON null and 200 with the list,
// which is a nil slice when empty. The SDK preserves these wire values.
// https://github.com/mattermost/mattermost/blob/v10.10.1/server/channels/api4/drafts.go
// https://github.com/mattermost/mattermost/blob/v12.1.0/server/channels/api4/drafts.go
export function correctDraftOperation(
  source: Fields,
  baseline: Fields,
  path: string,
) {
  const id = source.operationId;
  if (
    Object.hasOwn(baseline, path) ||
    !isDeepStrictEqual(source.tags, ["users", "drafts"]) ||
    Object.hasOwn(source, "security")
  )
    throw Error(`Review the pinned draft operation ${id}`);

  const operation = structuredClone(source);
  // The two source tags create duplicate exports in typescript-fetch.
  operation.tags = ["drafts"];

  if (id === "GetDrafts" || id === "UpsertDraft") {
    const responses = object(operation.responses, "draft responses");
    const response = object(responses[id === "GetDrafts" ? "200" : "201"], id);
    const json = object(object(response.content, id)["application/json"], id);
    const expected =
      id === "GetDrafts"
        ? { type: "array", items: draft }
        : { allOf: [draft], nullable: true };
    if (!isDeepStrictEqual(json.schema, expected))
      throw Error(`Review the pinned response for ${id}`);

    json.schema =
      id === "GetDrafts"
        ? { ...expected, nullable: true }
        : { type: "object", ...expected };
    // The generator's flattened scalar return property also inherits nullability
    // from referenced models. Only the operation can opt into a nullable reply.
    if (id === "UpsertDraft") operation["x-nullable-response"] = true;
  }

  if (id !== "GetDrafts") {
    // Both versions of Client4 send this on upsert and exact draft deletion.
    // https://github.com/mattermost/mattermost/blob/v10.10.1/webapp/platform/client/src/client4.ts#L4337-L4374
    // https://github.com/mattermost/mattermost/blob/v12.1.0/webapp/platform/client/src/client4.ts#L4984-L5021
    const parameters = operation.parameters ?? [];
    if (!Array.isArray(parameters) || parameters.some((p) => p.in === "header"))
      throw Error(`Review the pinned parameters for ${id}`);
    operation.parameters = [
      ...parameters,
      {
        name: "Connection-Id",
        in: "header",
        required: false,
        schema: { type: "string" },
      },
    ];
  }
  return operation;
}
