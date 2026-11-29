import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { PublishedPostBody } from "./PublishedPostBody.tsx";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";
import { searchPostRanges } from "./search-post-highlight.ts";
import { searchResultPatterns } from "./search-result-text.ts";

afterEach(cleanup);

test("highlights the loaded result across inline Markdown while leaving links and block boundaries intact", () => {
  const { container } = render(
    <PublishedLinkNavigation
      value={{ serverUrl: "https://example.test/", open: () => {} }}
    >
      <PublishedPostBody
        authorName="Anna"
        locale="en"
        message={
          "**win**dow, [win](https://example.test/)dow.\n\nwin\n\ndow.\n\nwin  \ndow."
        }
      />
    </PublishedLinkNavigation>,
  );
  const body = container.querySelector<HTMLElement>(".published-post");
  const pattern = searchResultPatterns("window -unrelated").post(undefined);
  if (!body || !pattern) throw Error("Missing the laid-out search fixture");
  const before = body.innerHTML;
  const ranges = searchPostRanges(body, pattern);
  expect(ranges.map((range) => range.toString())).toEqual(["window", "window"]);
  expect(ranges[0].startContainer.parentElement?.tagName).toBe("STRONG");
  expect(ranges[1].startContainer.parentElement?.tagName).toBe("A");
  expect(body.innerHTML).toBe(before);
});
