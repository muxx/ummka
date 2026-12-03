import { expect, test } from "vitest";
import {
  clearImageDisclosure,
  disclosureScope,
  imageDisclosure,
} from "./image-disclosure.ts";

test("selection follows the account, post and occurrence across a remount; commands clear only that account", () => {
  const a = disclosureScope("https://a.test", "me"),
    b = disclosureScope("https://b.test", "me");
  const forPost = () => imageDisclosure(a, "post", "image", true);
  expect(forPost().read()).toBe(false);
  forPost().toggle(true);
  expect(forPost().read()).toBe(true);
  const other = imageDisclosure(b, "post", "image", true);
  other.toggle(true);
  expect(imageDisclosure(a, "post", "second", true).read()).toBe(false);
  clearImageDisclosure(a, true);
  expect(forPost().read()).toBe(false);
  expect(other.read()).toBe(true);
  clearImageDisclosure(a, false);
  expect(forPost().read()).toBe(true);
  clearImageDisclosure(a);
  expect(forPost().read()).toBe(false);
});
