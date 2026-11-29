import { expect, test } from "vitest";
import { isChannelAddress, suggestChannelAddress } from "./channel-address.ts";

test.each([
  ["  Café Déjà-Vu  ", "cafe-deja-vu"],
  ["Straẞe · Æther", "strasse--aether"],
  ["Release  /  QA", "release----qa"],
  ["Design_2", "design_2"],
  ["- Channel -", "channel"],
  ["Только кириллица", ""],
  ["🧊 北海道", ""],
])("suggests the WebApp address for %s", (title, expected) => {
  expect(suggestChannelAddress(title)).toBe(expected);
});

test.each([
  ["a", true],
  ["0", true],
  ["v2_api-ui", true],
  ["a".repeat(64), true],
  ["a".repeat(65), false],
  [`${"a".repeat(26)}__${"b".repeat(26)}`, false],
  ["ops__archive", true],
  ["_a", false],
  ["z-", false],
  ["", false],
  ["one\n", false],
  ["A", false],
  ["альфа", false],
  ["a.b", false],
])("validates the explicit channel address %s", (value, expected) => {
  expect(isChannelAddress(value)).toBe(expected);
});
