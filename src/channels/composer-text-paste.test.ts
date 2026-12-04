import { expect, test } from "vitest";
import { lexPostMarkdown } from "../mattermost/post-markdown-lexer.ts";
import { formatComposerSelection } from "./composer-format.ts";
import {
  composerTextHistory,
  rememberComposerText,
} from "./composer-text-history.ts";
import { composerPasteText } from "./composer-text-paste.ts";

function clipboard(text: string, html = "", files = []) {
  return {
    files: files as unknown as FileList,
    getData: (type: string) => (type === "text/plain" ? text : html),
  };
}
test("a pasted URL replaces a label while pasting inside the URL slot remains ordinary text", () => {
  const data = clipboard("https://example.org/a(b)");
  expect(composerPasteText(data, "See [x] now", 4, 7)).toBe(
    "[\\[x\\]](https://example.org/a%28b%29)",
  );
  expect(composerPasteText(data, "[label](https://)", 8, 16)).toBeUndefined();
  expect(composerPasteText(data, "label", 2, 2)).toBeUndefined();
  expect(
    composerPasteText(clipboard("https://"), "label", 0, 5),
  ).toBeUndefined();
});
test("HTML tables preserve data rows, escape cell delimiters and fit between surrounding lines", () => {
  const data = clipboard(
    "a\tb",
    "<style>ignored</style><table><tr><td>a|b</td><td>c</td></tr><tr><td>d</td></tr></table>",
  );
  expect(composerPasteText(data, "ab", 1, 1)).toBe(
    "\n\n|  |  |\n| --- | --- |\n| a\\|b | c |\n| d |  |\n",
  );
  for (const prefix of ["Intro", "Intro\n", "Intro\n\n"]) {
    const inserted = composerPasteText(
      data,
      prefix,
      prefix.length,
      prefix.length,
    );
    expect(lexPostMarkdown(prefix + inserted).map((t) => t.type)).toContain(
      "table",
    );
  }
  expect(
    composerPasteText(
      clipboard("h", "<table><tr><th>H</th></tr><tr><td>💬</td></tr></table>"),
      "",
      0,
      0,
    ),
  ).toBe("| H |\n| --- |\n| 💬 |");
});

test("heading formatting toggles the touched lines including a partially selected line", () => {
  for (const [left, right] of [
    [0, 3],
    [2, 2],
  ]) {
    expect(
      formatComposerSelection(
        "heading",
        "### Release",
        [left, right, "none"],
        "",
      ).text,
    ).toBe("Release");
  }
  const first = formatComposerSelection(
    "heading",
    "one\ntwo\nkeep",
    [1, 7, "backward"],
    "",
  );
  expect(first.text).toBe("### one\n### two\nkeep");
  expect(
    formatComposerSelection("heading", first.text, first.selection, "").text,
  ).toBe("one\ntwo\nkeep");
});

test("sent text history belongs to one account and is limited to 100 confirmed messages", () => {
  const account = {};
  for (let i = 0; i < 103; i++) rememberComposerText(account, String(i));
  rememberComposerText(account, " ");
  expect(composerTextHistory(account)).toHaveLength(100);
  expect(composerTextHistory(account)?.[0]).toBe("3");
  expect(composerTextHistory({})).toBeUndefined();
});
