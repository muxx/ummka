import { globSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

// Touch WebViews can keep :hover after a tap, even outside the workspace (dialogs,
// login, settings). A hover media query alone also matches some mobile pointers.
test("every app hover selector excludes the mobile UI", () => {
  const sheets = globSync("src/**/*.css");
  expect(sheets).toContain("src/channels/frame.css");
  const unguarded: string[] = [];
  for (const file of sheets) {
    const css = readFileSync(file, "utf8");
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, "").split(/[{}]/);
    for (const rule of rules) {
      const selector = rule.replace(/\s+/g, " ").trim();
      const remainder = selector.replaceAll(
        /:hover:where\(\s*:not\(\[data-mobile-ui\] \*\)\s*\)/g,
        "",
      );
      if (
        /:hover\b/i.test(
          remainder.replaceAll(
            /:root:not\(\[data-mobile-ui\]\)[^,]*?:hover\b/g,
            "",
          ),
        )
      ) {
        unguarded.push(`${file} ${selector}`);
      }
    }
  }
  expect(unguarded).toEqual([]);
});
