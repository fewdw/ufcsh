# Working across threads and releases

Task, preview, CI and merge rules are in `AGENTS.md`; local previews are in
[local development](local-development.md). This page covers what those leave out.

## Start or resume

Use `./tools/status.sh` to see the last fetched release refs, recent unreleased
commits, disk space, seed time, active previews and task checkouts. It compares
local heads with the newest matching PR among the last 100 targeting develop.
An unknown PR or a closed PR can still have valuable local work. No cleanup runs.
Check open PRs separately for work with no local checkout.

Keep one thread responsible for a change through review. For overlapping
requests, compare scope and head commits before opening another branch.
For a handoff, put the expected behavior, a reproducer or regression test,
the checks run and any remaining risk in the draft PR. Keep private review
links in chat. For repeated review findings, turn the failure class into
a table of examples, including cases that must remain unchanged.

## Fast feedback

On a fresh checkout, `./start` installs both projects. For just one project,
use `./tools/install.sh server` or `./tools/install.sh client`. Both go through
the heavy wrapper. Each fresh checkout can restore its own writable copy
of a clean install from the common Git directory. The cache keeps the last
install per project and matches both package files, Node, npm, OS and CPU
architecture. Reinstalls, local dependencies, lifecycle hooks and custom npm
settings such as a user .npmrc use npm directly. For a clean install without
the cache, run `./tools/heavy.sh npm ci --prefix server` (or `client`).

```sh
./tools/test-server.sh card-sections.test.ts bfo-boards.test.ts
./tools/test-server.sh                       # all server tests
```

Use file names relative to `server/src`. The runner copies the nightly
development archive before opening it, migrates the private copy, disables sync
and runs files serially. It discards the copy after the run. The seed must
be a standalone snapshot from `tools/refresh-seed.sh`. For a private database
with pending WAL writes, use `DATA_DIR=/absolute/private/path ./tools/heavy.sh npm test --prefix server`
so SQLite takes a consistent backup. The scoring migration test uses invented
accounts. No private seed goes to GitHub Actions.

### Replay workflow checks

Run `python3 tools/evals/workflows.py` to check the first task push, a busy
heavy slot, selection of a single server test and recovery after a failed
deployment. Add `--ref HEAD` or another trusted local commit to compare
against that revision without switching branches.

The checks use temporary Git repositories and synthetic SQLite data. They
stub GitHub and SSH. They execute code from the selected revision, so only
use trusted commits. They need Python 3.9+, Node 26, Bash, Git and flock on
Linux. No npm install or development seed is needed.

### Keep large results out of the conversation

Save verbose output locally to investigate failures without repeating the
check. This preserves the exit code on failure and keeps stderr visible.

```sh
mkdir -p .local-preview
npm test --prefix client >.local-preview/client-tests.log && tail -n 8 .local-preview/client-tests.log
```

Use distinct names for concurrent checks. Inspect failures in the saved log
and keep private data out of chat and PRs. When splitting a review, give each
reviewer the relevant paths and test results so they can skip repeated discovery.

## Merge and release recovery

Only one merge or release script runs in this clone at a time. Each checks the
PR head and its CI workflow. Other threads can build, test and push tasks.
If develop moves during CI, rerun the task merge to update and test the new head.
If cleanup stops after a successful merge, inspect the retained checkout and
branches for newer work before deciding what to keep.

When a release stops after GitHub merges, fix or rerun the failed deployment
if necessary, then repeat `./tools/release.sh`. It resumes only if the second
parent of main is the current develop commit and their trees match. It checks
the deployment for that exact main commit before advancing develop. Diverging
branches require inspection. Never force-push either shared branch.

Readiness confirms the app can serve. For delayed imports, also name the
expected result, the next scheduled read, and whether the data has actually
changed. See [production](production.md) for backup and rollback procedures.

## VPS dev review (only when asked)

Run on the VPS in `/home/ubuntu/ufcsh-dev` (from the home server, through
`ssh ufcsh-vps`); never run the selector against the local clone.

| Request | Command |
| --- | --- |
| Task finished, queue it for dev | `./deploy/dev-review.sh ready BRANCH FULL_PUSHED_SHA` |
| Put this task in dev | `./deploy/dev-review.sh priority BRANCH SHA` |
| Don't deploy this task | `./deploy/dev-review.sh skip BRANCH` |
| Show the next finished task | `./deploy/dev-review.sh next` |
| Release the current task / it was merged | `./deploy/dev-review.sh release BRANCH` |
| What's on dev / waiting? | `./deploy/dev-review.sh status` |

- The first `ready` task deploys; later ones wait in a FIFO queue without polling.
  The owner keeps dev until it is merged, released, or explicitly replaced.
- `priority` keeps the previous task at the front of the queue.
- While a card is live on ufc.sh, a dev deploy stops before building (exit 75):
  production needs the VPS's cores. Retry after the card.
- `release` advances the queue only when the named branch owned dev. With nothing
  waiting, the container keeps running and the slot is free. Don't release a live
  review merely because the chat ended.
- A production deploy also advances the queue when the owner's commit is in the
  released `main`. A merge into `develop` deploys nothing, so release the slot.
- A failed or killed deploy keeps the slot with a `failed`/`deploying` status;
  retry the owner or use `priority`/`next`.
- Requests pin the pushed SHA, and the selector verifies the running container's
  revision and health itself. No browser is needed for that.

## Resource limits

- `./tools/heavy.sh COMMAND ...` serializes heavy work in each checkout. Linked
  task worktrees under `ufcsh-wt/` can use a second shared slot when the first
  is busy, user systemd is available, the host has at least four CPUs and
  16,000,000 KiB RAM, and at least 5 GiB is available. Each job still runs
  under a 2 GiB RAM and 512 MiB swap cap. The primary slot waits up to ten
  minutes for 2.5 GiB available memory. Ordinary clones and invocations with
  custom memory limits use only the primary slot. Set
  `UFC_HEAVY_MIN_AVAILABLE_KB=2621440` across all sessions to keep one slot.
  `UFC_HEAVY_LOCK` selects a separate, single lock for isolated fixtures.
- `deploy/build.sh` builds in its own BuildKit container (`ufcsh-bounded`, 2 GiB,
  two cores); dev runs under the same cap (`DEV_MEMORY_LIMIT`/`DEV_CPU_LIMIT`).
- `./tools/agent-session.sh codex` is an optional launcher that allows three
  sessions in one 2 GiB slice. Chats that T3 launches directly bypass it, so keep
  to about three active chats by hand.

Measured numbers are in [performance](performance.md).
