// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { hasExplicitGroupMessageMention } from "../mattermost/explicit-group-message-mentions.ts";
import { PublishedPostBody, PublishedPostCards } from "./PublishedPostBody.tsx";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test.each([
  ["ordered-list code", "1) Notes\n    ~~~text\n    @me\n    ~~~", true],
  [
    "ordered-list continuation",
    "10)  Notes\n    ~~~text\n    @me\n    ~~~",
    false,
  ],
  ["unordered-list continuation", "- Notes\n      ~~~text\n      @me", false],
  ["code inside a quote", "> ```text\n> @me", true],
  ["prose outside a quote", "> ```text\n> sample\n@me", false],
])("matches the published boundary in %s", (_name, message, isCode) => {
  const field = { value: message, short: false };
  const card = { fields: [field] };
  const body = render(
    <PublishedPostBody message={message} locale="en" authorName="Example" />,
  );
  const attachment = render(
    <PublishedPostCards cards={[card]} locale="en" authorName="Example" />,
  );
  for (const { container } of [body, attachment]) {
    expect(container.textContent).toContain("@me");
    const code = Array.from(container.querySelectorAll("pre code")).some(
      (block) => block.textContent.includes("@me"),
    );
    expect(code).toBe(isCode);
  }
  const keys = [{ key: "@me" }];
  expect(
    hasExplicitGroupMessageMention({ message, props: {} }, keys, false),
  ).toBe(!isCode);
  expect(
    hasExplicitGroupMessageMention(
      { message: "", props: { attachments: [card] } },
      keys,
      false,
    ),
  ).toBe(!isCode);
});
