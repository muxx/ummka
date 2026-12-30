import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const [, , branch, base] = process.argv;
const match =
  /^release\/v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/.exec(branch);
assert(match, "Expected release/vX.Y.Z");
const version = match[1];
const git = (...args: string[]) =>
  execFileSync("git", args, { encoding: "utf8" });
const files = ["package-lock.json", "package.json"];
assert.deepEqual(
  git(
    "diff",
    "--name-only",
    "--no-renames",
    "--ignore-submodules=none",
    "-z",
    base,
    "HEAD",
  ).split("\0"),
  [...files, ""],
  "A release PR must change only package.json and package-lock.json",
);

for (const file of files) {
  assert.match(git("ls-tree", "HEAD", "--", file), /^100644 blob /);
  const expected = JSON.parse(git("show", `${base}:${file}`));
  assert.notEqual(expected.version, version, "Version did not change");
  expected.version = version;
  if (file === "package-lock.json") expected.packages[""].version = version;
  // Compare bytes so duplicate keys and unrelated edits cannot hide in JSON.
  assert(
    git("show", `HEAD:${file}`) === `${JSON.stringify(expected, null, 2)}\n`,
    `Only the root package version may change to ${version} in ${file}`,
  );
}
console.log(`Verified version-only change to ${version}`);
