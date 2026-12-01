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

test("highlights a resolved name when the search matches its authored login", () => {
  const { getByRole } = render(
    <section aria-label="Published test result">
      <p>
        Check{" "}
        <button type="button">
          <bdi data-mention-literal="@vera">@Вера Ледовая</bdi>
        </button>
        , please.
      </p>
      <button type="button">@vera</button>
    </section>,
  );
  const body = getByRole("region", { name: "Published test result" });
  expect(
    searchPostRanges(body, /vera/gu).map((range) => range.toString()),
  ).toEqual(["@Вера Ледовая"]);
  expect(
    searchPostRanges(body, /check @vera, please/giu).map((range) =>
      range.toString(),
    ),
  ).toEqual(["Check @Вера Ледовая, please"]);
});

test("keeps the authored match after a compact table mention resolves to a display name", () => {
  const { getByRole, rerender } = render(
    <table>
      <tbody>
        <tr>
          <td>@vera</td>
        </tr>
      </tbody>
    </table>,
  );
  const table = getByRole("table");
  const pattern = searchResultPatterns("vera").post(undefined);
  if (!pattern) throw Error("Missing search match");
  expect(
    searchPostRanges(table, pattern).map((range) => range.toString()),
  ).toEqual(["vera"]);
  rerender(
    <table>
      <tbody>
        <tr>
          <td>
            <span className="published-mention" data-kind="person">
              <bdi
                data-mention-literal="@vera"
                data-copy-mention-display="@Aria North"
              >
                @Aria North
              </bdi>
            </span>
          </td>
        </tr>
      </tbody>
    </table>,
  );
  expect(
    searchPostRanges(table, pattern).map((range) => range.toString()),
  ).toEqual(["@Aria North"]);
  expect(getByRole("cell").querySelector("button")).toBeNull();
});
