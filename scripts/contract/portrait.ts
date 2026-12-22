import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

// The notification worker needs only identity and deletion fields. Derive their
// wire types from the corrected schemas used by the full application.
const [input, output] = process.argv.slice(2);
const spec = JSON.parse(readFileSync(input, "utf8"));
function fields(model: string, required: string[]) {
  const properties = spec.components.schemas[model].properties;
  for (const name of required) assert.ok(properties[name], model + "." + name);
  return {
    type: "object",
    required,
    properties: Object.fromEntries(
      required.map((key) => [key, properties[key]]),
    ),
  };
}
writeFileSync(
  output,
  JSON.stringify({
    openapi: spec.openapi,
    info: {
      title: "Mattermost notification fields",
      version: spec.info.version,
    },
    paths: {},
    components: {
      schemas: {
        PortraitPost: fields("Post", [
          "id",
          "user_id",
          "channel_id",
          "create_at",
          "update_at",
          "delete_at",
          "type",
          "props",
        ]),
        PortraitChannel: fields("Channel", ["id", "name", "delete_at", "type"]),
      },
    },
  }),
);
