import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

// Keep scheduled refreshes from replacing a queued tag publication.
const workflow = parse(readFileSync(".github/workflows/linux-apt.yml", "utf8"));
assert.deepEqual(workflow.concurrency, {
  group: "linux-apt-pages",
  queue: "max",
  "cancel-in-progress": false,
});
for (const job of Object.values(workflow.jobs)) {
  assert.equal(job.concurrency, undefined, "Queue the whole publication once");
}

// Both publication paths must verify the live package set before deploying.
const { prepare, deploy } = workflow.jobs;
assert.equal(prepare.environment, "apt-signing");
assert.equal(deploy.environment, "github-pages");
assert.equal(deploy.needs, "prepare");
assert.match(
  prepare.steps.find((step) => step.id === "tests").run,
  /verify-linux-apt-tests.sh verified/,
);
assert.match(deploy.steps.at(-2).run, /verify-linux-apt-tests.sh --recheck/);
assert.match(deploy.steps.at(-1).uses, /^actions\/deploy-pages@/);

const { jobs } = parse(readFileSync(".github/workflows/ci.yml", "utf8"));
const release = jobs.publish;
const apt = jobs["publish-apt"];
// Default success() still requires every ordinary release check, even if APT is red.
assert.deepEqual(release.needs, [
  "javascript",
  "mattermost",
  "linux",
  "linux-appimage",
  "appimage-container",
  "macos",
  "android",
]);
assert.equal(release.if, "github.ref_type == 'tag'");
assert.doesNotMatch(JSON.stringify(release), /linux-apt|UMMKA_APT_/);
assert.deepEqual(apt.needs, ["publish", "linux-apt"]);
for (const condition of [
  "vars.UMMKA_APT_ENABLED == 'true'",
  "needs.publish.outputs.created_attempt == github.run_attempt",
  "needs.linux-apt.result == 'success'",
  "needs.linux-apt.outputs.verified != ''",
]) {
  assert.ok(apt.if.split(" && ").includes(condition));
}
// Attempt 2 can create the first release before linux-apt looks it up.
// Both the recovered DEB and the candidate are eligible on that attempt.
// A copied publish output from attempt 1 must not trigger another deployment.
assert.doesNotMatch(apt.if, /\|\||always\(|published/);
assert.match(
  release.outputs.created_attempt,
  /^\$\{\{ steps\.release\.outputs\.created_attempt \}\}$/,
);
for (const step of release.steps.slice(-3))
  assert.equal(step.if, "steps.existing.outputs.published != 'true'");
assert.match(
  release.steps.at(-1).run,
  /gh release create[\s\S]+created_attempt=\$GITHUB_RUN_ATTEMPT/,
);

const retry = parse(
  readFileSync(".github/workflows/retry-linux-apt.yml", "utf8"),
).jobs.retry;
assert.match(retry.if, /workflow_run.run_attempt == 1/);
assert.match(retry.if, /workflow_run.event == 'push'/);
assert.match(
  retry.if,
  /workflow_run.head_repository.full_name == github.repository/,
);
assert.equal(retry.environment, undefined);
assert.equal(retry.steps.length, 1);
const [step] = retry.steps;
assert.equal(step.uses, undefined);
assert.doesNotMatch(JSON.stringify(step), /secrets\./);

// Execute the actual workflow commands with only fixture responses. No GitHub token.
const tag = "v1.2.3";
const sha = "a".repeat(40);
const common = {
  run_id: 42,
  run_attempt: 1,
  head_branch: tag,
  head_sha: sha,
  status: "completed",
};
const published = { ...common, name: "publish", conclusion: "success" };
const failed = { ...common, name: "linux-apt", conclusion: "failure", id: 19 };
function simulate(
  command,
  {
    checks = [published, failed],
    attempt = 1,
    commit = sha,
    releases = [[{ tag_name: tag, draft: false, prerelease: false }]],
  } = {},
) {
  const mock = `GITHUB_OUTPUT=$(mktemp)
  trap 'cat "$GITHUB_OUTPUT"; rm -f "$GITHUB_OUTPUT"' EXIT
  gh() {
    case "$*" in
      "api --paginate --slurp repos/muxx/ummka/actions/runs/42/attempts/1/jobs?per_page=100") echo "$JOBS" ;;
      "api --paginate --slurp repos/muxx/ummka/releases?per_page=100") echo "$RELEASES" ;;
      "api repos/muxx/ummka/releases/tags/v1.2.3") echo '{"tag_name":"v1.2.3","draft":false,"prerelease":false}' ;;
      "api repos/muxx/ummka/commits/v1.2.3 --jq .sha") echo "$CURRENT" ;;
      "api repos/muxx/ummka/actions/runs/42 --jq .run_attempt") echo "$ATTEMPT" ;;
      "api --method POST repos/muxx/ummka/actions/jobs/19/rerun") echo retry ;;
      *) exit 99 ;;
    esac
  }`;
  return execFileSync("bash", ["-ec", `${mock}\n${command}`], {
    encoding: "utf8",
    stdio: "pipe",
    env: {
      PATH: process.env.PATH,
      TMPDIR: process.env.TMPDIR,
      GITHUB_REPOSITORY: "muxx/ummka",
      RUN_ID: "42",
      RELEASE_TAG: tag,
      COMMIT: sha,
      CURRENT: commit,
      ATTEMPT: String(attempt),
      JOBS: JSON.stringify([{ jobs: [] }, { jobs: checks }]),
      RELEASES: JSON.stringify(releases),
    },
  }).trim();
}
const lookup = release.steps.find((item) => item.id === "existing").run;
assert.equal(simulate(lookup), "published=true");
assert.equal(
  simulate(lookup, { releases: [[], [{ tag_name: "v1.2.4" }]] }),
  "published=false",
);
for (const item of [
  { tag_name: tag, draft: true, prerelease: false },
  { tag_name: tag, draft: false, prerelease: true },
]) {
  assert.throws(() => simulate(lookup, { releases: [[item]] }));
}
assert.equal(simulate(step.run), "retry");
assert.equal(simulate(step.run, { attempt: 2 }), "");
assert.throws(() => simulate(step.run, { commit: "b".repeat(40) }));
for (const checks of [
  [failed],
  [published],
  [published, failed, failed],
  [published, { ...failed, conclusion: "cancelled" }],
  [published, { ...failed, conclusion: "success" }],
  [published, { ...failed, head_branch: "master" }],
  [published, { ...failed, head_sha: "b".repeat(40) }],
  [published, { ...failed, run_attempt: 2 }],
])
  assert.equal(simulate(step.run, { checks }), "");
