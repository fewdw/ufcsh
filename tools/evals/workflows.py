#!/usr/bin/env python3
"""Replay trusted project scripts against disposable local data, without an agent."""

import argparse
import fcntl
from pathlib import Path
import shutil
import sqlite3
import subprocess
import tempfile

PROJECT = Path(__file__).resolve().parents[2]


def require(condition, reason):
    if not condition:
        raise AssertionError(reason)


class Fixture:
    def __init__(self, root, ref):
        self.root, self.repo, self.ref = root, root / "repo", ref
        self.repo.mkdir()
        (root / "bin").mkdir()
        self.env = dict(
            HOME=str(root), TMPDIR=str(root), PATH=f"{root}/bin:/usr/bin:/bin",
            GIT_CONFIG_NOSYSTEM="1", GIT_ALLOW_PROTOCOL="file",
            UFC_HEAVY_LOCK=str(root / "heavy.lock"), UFC_HEAVY_WAIT_SECONDS="0",
            UFC_GIT_LOCK=str(root / "git.lock"),
        )
        for name in ("ssh", "gh", "systemctl"):
            self.stub(name, "exit 97")

    def stub(self, name, body):
        target = self.root / "bin" / name
        target.write_text("#!/bin/bash\nset -eu\n" + body + "\n")
        target.chmod(0o700)

    def copy(self, name):
        source = (PROJECT / name).read_bytes() if not self.ref else subprocess.check_output(
            ["git", "show", f"{self.ref}:{name}"], cwd=PROJECT,
        )
        target = self.repo / name
        target.parent.mkdir(exist_ok=True, parents=True)
        target.write_bytes(source)

    def run(self, *args, check=True, **env):
        return subprocess.run(args, cwd=self.repo, env=self.env | env, text=True,
                              capture_output=True, timeout=15, check=check)

    def git(self, *args):
        return self.run("git", *args).stdout.strip()

    def init(self):
        self.git("init", "-b", "main")
        self.git("config", "user.name", "Fixture")
        self.git("config", "user.email", "fixture@example.test")
        self.git("commit", "--allow-empty", "-m", "base")
        self.git("switch", "-c", "develop")
        self.git("init", "--bare", "../origin")
        self.git("remote", "add", "origin", str(self.root / "origin"))
        self.git("push", "origin", "main", "develop")


def first_push(f):
    f.init()
    f.copy("tools/new-task.sh")
    result = f.run("bash", "tools/new-task.sh", "feat/example")
    task = f.root / "ufcsh-wt/example"
    require(f.git("-C", task, "rev-parse", "HEAD") == f.git("rev-parse", "origin/develop"),
            "task did not start at origin/develop")
    upstream = f.git("for-each-ref", "--format=%(upstream:short)", "refs/heads/feat/example")
    require(not upstream, f"task was created tracking {upstream}")
    require("git push -u origin HEAD" in result.stdout, "missing first-push guidance")
    f.git("-C", task, "commit", "--allow-empty", "-m", "task")
    f.git("-C", task, "push", "-u", "origin", "HEAD")
    require(f.git("-C", task, "rev-parse", "@{upstream}") == f.git("rev-parse", "feat/example")
            and f.git("rev-parse", "origin/develop") == f.git("rev-parse", "develop"),
            "first push did not isolate the task branch")


def heavy_timeout(f):
    f.copy("tools/heavy.sh")
    with (f.root / "heavy.lock").open("w") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        result = f.run("bash", "tools/heavy.sh", "touch", "started", check=False)
    require(result.returncode != 0 and not (f.repo / "started").exists(),
            "command ran or reported success with a busy slot")
    require("timed out" in result.stderr.lower() and "did not start" in result.stderr.lower(),
            "timeout left it unclear whether the command ran")


def named_test(f):
    f.copy("server/src/test-runner.ts")
    node = shutil.which("node")
    if not node:
        raise RuntimeError("Node 26 required")
    src = f.repo / "server/src"
    (src.parent / "package.json").write_text('{"type":"module"}')
    seed = f.root / "ufc.db"
    with sqlite3.connect(seed) as db:
        db.execute("create table fixture (n integer)")
    db.close()
    (src / "db.ts").write_text("""
import { DatabaseSync } from 'node:sqlite';
if (process.env.DATA_DIR === process.env.HOME) throw Error('using seed directly');
export const db = new DatabaseSync(process.env.DATA_DIR + '/ufc.db');
db.exec('insert into fixture values (1)');
""")
    for name in ("requested", "unrelated"):
        (src / f"{name}.test.ts").write_text(
            f"import fs from 'node:fs'; fs.writeFileSync(process.env.HOME + '/{name}', 'ran');"
        )
    f.run(node, "server/src/test-runner.ts", "requested.test.ts", DATA_DIR=str(f.root))
    require((f.root / "requested").exists(), "requested test did not run")
    require(not (f.root / "unrelated").exists(), "runner silently ran unrelated tests")


def release_resume(f):
    f.init()
    for name in ("tools/release.sh", "tools/pr-lib.sh"):
        f.copy(name)
    f.git("commit", "--allow-empty", "-m", "release candidate")
    f.git("switch", "main")
    f.git("merge", "--no-ff", "develop", "-m", "release")
    f.git("push", "origin", "main", "develop")
    f.git("switch", "develop")
    f.stub("gh", """
case "$*" in
  "repo view "*) echo fixture/repo ;;
  "run list --workflow ci.yml --branch main --event push --commit $(git rev-parse origin/main) "*)
    echo "7 completed $DEPLOY run" ;;
  "run view 7 "*"deploy-production"*) echo "$DEPLOY" ;;
  *) exit 97 ;;
esac""")
    result = f.run("bash", "tools/release.sh", DEPLOY="failure", check=False)
    require(result.returncode != 0 and "deploy-production: failure" in result.stderr,
            "rerun did not flag a failed deployment of the merged commit")
    require(f.git("rev-parse", "origin/develop") != f.git("rev-parse", "origin/main"),
            "advanced develop after failed deployment")
    f.run("bash", "tools/release.sh", DEPLOY="success")
    require(f.git("rev-parse", "origin/develop") == f.git("rev-parse", "origin/main"),
            "did not finish the fast-forward after successful deployment")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ref", help="trusted local Git revision, e.g. 8299192 (default: working tree)")
    ref = parser.parse_args().ref
    if ref:
        ref = subprocess.check_output(
            ["git", "rev-parse", "--verify", "--end-of-options", f"{ref}^{{commit}}"],
            cwd=PROJECT, text=True,
        ).strip()
    cases = first_push, heavy_timeout, named_test, release_resume
    passed = 0
    for case in cases:
        with tempfile.TemporaryDirectory(prefix="ufcsh-eval-") as root:
            try:
                case(Fixture(Path(root), ref))
            except AssertionError as error:
                print(f"FAIL {case.__name__}: {error}")
            except (OSError, RuntimeError, subprocess.SubprocessError) as error:
                print(f"ERROR {case.__name__}: {error}")
            else:
                passed += 1
                print(f"PASS {case.__name__}")
    print(f"{ref[:8] if ref else 'working tree'}: {passed}/{len(cases)} passed")
    return int(passed != len(cases))


if __name__ == "__main__":
    raise SystemExit(main())
