import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { PublishedCompactText } from "./PublishedCompactText.tsx";
import { PublishedPostBody } from "./PublishedPostBody.tsx";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";
import { publishedPostDocument } from "./published-post-document.ts";
import { compactPostText } from "./published-post-excerpt.ts";

afterEach(cleanup);

test("opens only the requested domain next to a permalink and file", async () => {
  const open = vi.fn();
  const message =
    "https://chat.test/team/pl/post Проверьте status.example.org, потом ответьте. Инструкция в README.md.";
  render(
    <PublishedLinkNavigation value={{ serverUrl: "https://chat.test", open }}>
      <PublishedPostBody message={message} locale="ru" authorName="Вера" />
    </PublishedLinkNavigation>,
  );
  const links = screen.getAllByRole("link");
  expect(links.map((link) => link.textContent)).toEqual([
    "https://chat.test/team/pl/post",
    "status.example.org",
  ]);
  const user = userEvent.setup();
  await user.hover(links[1]);
  expect(open).not.toHaveBeenCalled();
  expect(links[1].hasAttribute("data-tooltip")).toBe(false);
  await user.tab();
  await user.tab();
  await user.keyboard("{Enter}");
  expect(open).toHaveBeenCalledExactlyOnceWith(
    "https://status.example.org/",
    links[1],
  );
});

test.each(["full", "compact"])(
  "shows the destination only for authored web links in %s Markdown",
  async (mode) => {
    const open = vi.fn();
    const url = "https://example.test/guide";
    const message = [
      '[**Guide**](http://docs.test/help?a=1&amp;b=2#top "Title")',
      `[${url}](${url})`,
      url,
      `<${url}>`,
      "www.example.test",
      "[Email](mailto:hello@example.test)",
    ].join(" ");
    render(
      <PublishedLinkNavigation value={{ serverUrl: "https://chat.test", open }}>
        {mode === "full" ? (
          <PublishedPostBody message={message} locale="en" authorName="Alex" />
        ) : (
          <PublishedCompactText
            content={compactPostText(publishedPostDocument({ message }))}
            interactive="en"
          />
        )}
      </PublishedLinkNavigation>,
    );
    const links = screen.getAllByRole("link");
    const destination = "http://docs.test/help?a=1&b=2#top";
    expect(links.map((link) => link.getAttribute("data-tooltip"))).toEqual([
      destination,
      url,
      null,
      null,
      null,
      null,
    ]);
    const guide = screen.getByRole("link", { name: "Guide" });
    expect(guide.getAttribute("aria-description")).toBe(destination);
    expect(guide.hasAttribute("title")).toBe(false);
    await userEvent.click(guide);
    expect(open).toHaveBeenCalledWith(destination, guide);
  },
);
