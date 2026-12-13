import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Real refs, worktrees and pushes, with a disposable local origin. No credentials,
// GitHub, Tailscale, shared locks, VPS or developer checkout needed.
function fixture(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), "ufcsh-delivery-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo"), task = path.join(root, "task"), bin = path.join(root, "bin");
  mkdirSync(repo);
  mkdirSync(bin);
  const git = (...args: string[]) => execFileSync("git", args, {
    cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  git("init", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "test@example.test");
  git("init", "--bare", "../origin");
  git("remote", "add", "origin", path.join(root, "origin"));
  cpSync(new URL("../../tools", import.meta.url), path.join(repo, "tools"), { recursive: true });
  const notes = path.join(repo, "client/src/pages/InfoPage.tsx");
  mkdirSync(path.dirname(notes), { recursive: true });
  writeFileSync(notes, '<Section id="changelog">\nold\n</Section>\n');
  writeFileSync(path.join(repo, "start"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
  git("add", ".");
  git("commit", "-m", "base");
  git("switch", "-c", "develop");
  git("push", "origin", "main", "develop");
  execFileSync("bash", ["tools/new-task.sh", "feat/example"], {
    cwd: repo, env: { ...process.env, UFC_GIT_LOCK: path.join(root, "lock") }, stdio: "pipe",
  });
  assert.equal(git("for-each-ref", "--format=%(upstream)", "refs/heads/feat/example"), "");
  git("worktree", "move", "../ufcsh-wt/example", task);
  git("-C", task, "commit", "--allow-empty", "-m", "feature");
  git("push", "origin", "feat/example");
  writeFileSync(path.join(bin, "ssh"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
  writeFileSync(path.join(bin, "gh"), `#!/bin/bash
set -eu
case "$*" in
  "repo view "*) echo fixture/repo ;;
  "pr view "*"--json state,"*) echo 'OPEN develop feat/example false Example' ;;
  "pr list --base main "*) ;;
  "pr create --draft --base main --head develop "*) touch "$TEST_ROOT/release"; echo https://example.test/pull/7 ;;
  "pr view "*"--json headRefOid"*)
    if [[ -f $TEST_ROOT/release ]]; then git rev-parse origin/develop; else git rev-parse origin/feat/example; fi ;;
  "pr view "*"--json isDraft"*) echo true ;;
  "pr ready "*) touch "$TEST_ROOT/ready" ;;
  "api repos/fixture/repo/actions/workflows/ci.yml/runs?event=pull_request&head_sha="*)
    id=1
    if [[ -f $TEST_ROOT/ready ]]; then id=2; fi
    echo '{"workflow_runs":[{"id":3,"pull_requests":[{"number":88}],"status":"completed","conclusion":"success"},{"id":'"$id"',"pull_requests":[{"number":7}],"status":"completed","conclusion":"success","html_url":"run"}]}' ;;
  "run view 2 "*)
    if [[ \${EDIT:-} ]]; then touch "$TEST_ROOT/task/new-work"; fi
    if [[ \${MOVE:-} ]]; then
      git -C "$TEST_ROOT/task" commit -q --allow-empty -m more
      git push -q origin feat/example
    fi
    echo "\${CHECK:-success}" ;;
  "api -X PUT repos/fixture/repo/pulls/7/merge -f merge_method=squash "*) touch "$TEST_ROOT/merged" ;;
  "api -X PUT repos/fixture/repo/pulls/7/merge -f merge_method=merge -f sha=$(git rev-parse origin/develop) "*)
    git switch -q main
    git merge -q --no-ff develop -m release
    git push -q origin main
    git switch -q develop
    git rev-parse origin/main ;;
  "run list --workflow ci.yml --branch main --event push --commit $(git rev-parse origin/main) "*) echo '5 completed success run' ;;
  "run view 5 "*) echo "\${DEPLOY:-success}" ;;
  *) echo "Unexpected call: $*" >&2; exit 17 ;;
esac
`);
  chmodSync(path.join(bin, "gh"), 0o755);
  const run = (name: "merge" | "release", extra: NodeJS.ProcessEnv = {}) => {
    const result = spawnSync("bash", [`tools/${name}.sh`, ...(name === "merge" ? ["7"] : [])], {
      cwd: repo, encoding: "utf8", timeout: 10000,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TEST_ROOT: root, UFC_GIT_LOCK: path.join(root, "lock"), ...extra },
    });
    assert.ifError(result.error);
    return { code: result.status, output: result.stdout + result.stderr };
  };
  return { root, git, run, notes, task };
}

test("merge requires the new PR's checks job and preserves concurrent edits", t => {
  const f = fixture(t);
  const skipped = f.run("merge", { CHECK: "skipped" });
  assert.equal(skipped.code, 1, skipped.output);
  assert.match(skipped.output, /CI did not pass/);
  assert.ok(!existsSync(path.join(f.root, "merged")));
  rmSync(path.join(f.root, "ready"));
  const edited = f.run("merge", { EDIT: "1" });
  assert.equal(edited.code, 1, edited.output);
  assert.match(edited.output, /changed during CI/);
  assert.ok(existsSync(path.join(f.root, "merged")));
  assert.ok(existsSync(path.join(f.task, "new-work")));
});

test("a new commit during CI survives task cleanup", t => {
  const f = fixture(t);
  const result = f.run("merge", { MOVE: "1" });
  assert.match(result.output, /changed during CI/);
  assert.equal(f.git("log", "-1", "--format=%s", "origin/feat/example"), "more");
  assert.ok(existsSync(f.task));
});

test("an unchanged task still cleans up both branches and its checkout", t => {
  const f = fixture(t);
  const result = f.run("merge");
  assert.equal(result.code, 0, result.output);
  assert.ok(!existsSync(f.task));
  assert.equal(f.git("branch", "-a", "--list", "*feat/example"), "");
});

test("release ignores unrelated page edits and resumes only a successful deployment", t => {
  const f = fixture(t);
  writeFileSync(f.notes, "unrelated\n", { flag: "a" });
  f.git("commit", "-am", "support copy");
  f.git("push", "origin", "develop");
  assert.match(f.run("release").output, /replace the changelog/);
  writeFileSync(f.notes, '<Section id="changelog">\nnew\n</Section>\n');
  f.git("commit", "-am", "notes");
  f.git("push", "origin", "develop");
  const failure = f.run("release", { DEPLOY: "failure" });
  assert.equal(failure.code, 1, failure.output);
  assert.match(failure.output, /deploy-production: failure/);
  assert.notEqual(f.git("rev-parse", "origin/main"), f.git("rev-parse", "origin/develop"));
  const success = f.run("release");
  assert.equal(success.code, 0, success.output);
  assert.match(success.output, /Resuming release/);
  assert.equal(f.git("rev-parse", "origin/main"), f.git("rev-parse", "origin/develop"));
});
