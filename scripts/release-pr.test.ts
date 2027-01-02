import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

test("only a version bump may skip the platform suites", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "ummka-release-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH,
    HOME: cwd,
    GITHUB_HEAD_REF: "release/v1.2.3",
    CI: "true",
    CM_BUILD_DIR: cwd,
    CM_PROJECT_ID: "project",
    CM_BUILD_ID: "build",
    CM_BRANCH: "release/v1.2.3",
    CM_PULL_REQUEST: "true",
    CM_PULL_REQUEST_DEST: "master",
  };
  const git = (...args: string[]) => execFileSync("git", args, { cwd, env });
  git("init", "--quiet", "-b", "master");
  git("remote", "add", "origin", ".");
  git("remote", "add", "source", ".");
  mkdirSync(join(cwd, "scripts"));
  copyFileSync("scripts/release-pr.ts", join(cwd, "scripts/release-pr.ts"));
  const commit = (version: string, root = version, dep = "1.0.0") => {
    const write = (file: string, data: object) =>
      writeFileSync(join(cwd, file), `${JSON.stringify(data, null, 2)}\n`);
    write("package.json", { version });
    write("package-lock.json", {
      version,
      packages: {
        "": { version: root },
        "node_modules/example": { version: dep },
      },
    });
    git("add", ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "commit",
      "-qm",
      version,
    );
  };
  commit("1.2.2");
  git("update-ref", "refs/remotes/origin/master", "master");
  git("checkout", "-qb", env.GITHUB_HEAD_REF);
  commit("1.2.3");

  const { jobs } = parse(readFileSync(".github/workflows/ci.yml", "utf8"));
  const verify = jobs.javascript.steps.find((step: { run?: string }) =>
    step.run?.includes("release-pr.ts"),
  ).run;
  const check = (branch = env.GITHUB_HEAD_REF) =>
    spawnSync("bash", ["-eo", "pipefail", "-c", verify], {
      cwd,
      env: { ...env, GITHUB_HEAD_REF: branch },
      encoding: "utf8",
    });
  const result = check();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Verified version-only/);
  assert.equal(check("release/v1.2.4").status, 1);
  assert.equal(check("release/main").status, 1);

  // The full installer cannot get past mkdir in this fixture.
  const bin = join(cwd, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "mkdir"), "#!/bin/sh\nexit 42\n", { mode: 0o755 });
  const apple = (target: string, overrides = {}) =>
    spawnSync("bash", [resolve("scripts/check-apple-codemagic.sh"), target], {
      cwd,
      env: { ...env, PATH: `${bin}:${env.PATH}`, ...overrides },
      encoding: "utf8",
    });
  for (const target of ["ios", "macos"]) {
    const run = apple(target);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Verified version-only/);
    assert.equal(apple(target, { CM_PULL_REQUEST: "false" }).status, 42);
    assert.equal(apple(target, { CM_BRANCH: "release/v1.2.4" }).status, 42);
    assert.equal(apple(target, { CM_BRANCH: "feature/editor" }).status, 42);
    assert.equal(apple(target, { CM_PULL_REQUEST_DEST: "other" }).status, 42);
  }
  git("remote", "set-url", "source", "../fork");
  assert.equal(apple("ios").status, 42);
  rmSync(bin, { recursive: true });
  // Start each invalid PR from the same base as the valid one.
  const reject = (root: string, dep?: string) => {
    git("reset", "--soft", "master");
    commit("1.2.3", root, dep);
    assert.equal(check().status, 1);
  };
  reject("1.2.2");
  reject("1.2.3", "2.0.0");
  writeFileSync(join(cwd, "scripts/release-pr.ts"), "");
  reject("1.2.3");
});

test("supersede the entire PR or master run and isolate publication", () => {
  const { concurrency, jobs } = parse(
    readFileSync(".github/workflows/ci.yml", "utf8"),
  );
  assert.deepEqual(concurrency, {
    group: `native-host-\${{ github.ref_type == 'tag' && github.run_id || github.ref }}`,
    "cancel-in-progress": `\${{ github.ref_type != 'tag' }}`,
  });
  for (const job of Object.values(jobs))
    assert(!Object.hasOwn(job as object, "concurrency"));
  const { workflows } = parse(readFileSync("codemagic.yaml", "utf8"));
  for (const workflow of [workflows.ios, workflows.macos]) {
    assert.equal(workflow.triggering.cancel_previous_builds, true);
    assert.deepEqual(workflow.triggering.events, ["pull_request", "push"]);
  }
});

test("GitHub runs Apple checks with full CI and signs only tagged builds", () => {
  const { jobs } = parse(readFileSync(".github/workflows/ci.yml", "utf8"));
  const full = jobs.javascript.steps.find(
    (step: { run?: string }) => step.run === "make check-js",
  ).if;
  assert.ok(full);
  assert.equal(jobs.macos.if, full);
  const ios = jobs["ios-package"];
  assert.equal(ios.if, `github.ref_type != 'tag' && (${full})`);
  assert.ok(
    ios.steps.some((step: { run?: string }) => step.run === "make check-ios"),
  );
  const screens = ios.steps.find(
    (step: { with?: { name?: string } }) => step.with?.name === "ios-launch",
  );
  assert.equal(screens.with.path, "artifacts/ios-launch/*.png");
  assert.equal(
    screens.if,
    `\${{ !cancelled() && hashFiles('artifacts/ios-launch/*.png') != '' }}`,
  );
  const signing = jobs.macos.steps.find((step: { run?: string }) =>
    step.run?.includes("sign-macos-release.sh"),
  );
  assert.equal(signing.if, "github.ref_type == 'tag'");
});
