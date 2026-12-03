import { expect, test, vi } from "vitest";
import {
  clearImageDisclosure,
  disclosureScope,
  imageDisclosure,
  observeImageDefault,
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

test("a confirmed preference survives restart and an older preference read", async () => {
  const scope = disclosureScope("https://a.test", "offline");
  clearImageDisclosure(scope, false);
  const stale = observeImageDefault(scope);
  clearImageDisclosure(scope, true);
  stale();
  vi.resetModules();
  const fresh = await import("./image-disclosure.ts");
  expect(fresh.imageDisclosure(scope, "p", "file", false).read()).toBe(false);
  fresh.observeImageDefault(scope)();
  expect(fresh.imageDisclosure(scope, "p", "file", false).read()).toBe(true);
  fresh.clearImageDisclosure(scope);
});
