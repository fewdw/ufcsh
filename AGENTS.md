# UFC.sh development

Accuracy first. Keep the UI fast, simple, and correct in light/dark mode and on
small/large screens. Prefer the smallest maintainable solution.

## Two hosts

- **Home server** (`dev-pc`, clone `/home/fred/Projects/ufcsh`): features are built
  and reviewed here.
- **VPS** (`ssh ufcsh-vps`): production `ufc.sh` runs clean `main` from
  `/home/ubuntu/ufcsh`; `dev.ufc.sh` deploys from `/home/ubuntu/ufcsh-dev`. Never
  edit, branch, stash, or commit in either.

## Tasks

- When resuming or checking for overlap, run `./tools/status.sh` and check
  matching PRs. Keep one owner for a change across threads. A closed PR alone
  does not authorize deleting its worktree.
- Every task gets its own branch and worktree: `./tools/new-task.sh feat/NAME`
  (`feat`, `bug`, `perf`, `chore`) creates `../ufcsh-wt/NAME` from fresh
  `origin/develop`. Work only there.
- Find owners with `rg -in 'polling' docs/project-map.md` (replace the term).
  For a broad task, skim the index with `rg -n '^## |^\| ' docs/project-map.md |
  cut -c1-80`, then read the relevant rows in full.

## Showing the work

- **"Give me a Tailscale URL" / "send ts url" (default):** run `./start` in the task
  worktree and reply with the URL it prints. Edits hot reload; leave it running for
  review. `./start stop` when the task is merged or dropped; `./start logs` if it
  fails. Previews copy a nightly snapshot of dev.ufc.sh's data
  (`tools/refresh-seed.sh`); `./start reseed` gives an older preview a fresh copy.
- **"Put X in dev" (only when asked):** push, then
  `ssh ufcsh-vps 'cd /home/ubuntu/ufcsh-dev && ./deploy/dev-review.sh priority BRANCH FULL_PUSHED_SHA'`.
  Report the branch and ask to reload dev. Other commands (`status`, `next`,
  `release BRANCH`) are in `docs/agent-workflow.md`. Never use `dev.sh` or the
  internal selector directly.
- Previews are tailnet-only: Tailscale Serve, never Funnel; servers stay on loopback.
- Never include Tailscale URLs in PR titles, descriptions, or comments. Share
  preview URLs only in the chat.

## Proportional verification

- Docs, comments, obvious copy fixes: inspect the diff. Isolated behavior: relevant
  existing tests/checks. Visual or interaction changes: look at the affected screen
  in the preview when that resolves uncertainty. Never open a browser merely to
  prove completion.
- Data, records, statistics, schema, auth, or shared logic: meaningful regression
  checks, expanding coverage with risk. A one-line formula can be high risk.
- Run installs, TypeScript, builds, and the full server suite through
  `./tools/heavy.sh COMMAND ...`. Reuse passed checks while relevant code is
  unchanged. Don't add tests that merely repeat trivial implementation.
- For verbose checks, save stdout in this worktree's ignored `.local-preview/`
  and read the summary first. Keep stderr visible. On failure inspect the saved
  log before rerunning. See `docs/agent-workflow.md` for an example.
- After installing server dependencies, run `./tools/test-server.sh NAME.test.ts`
  (paths under `server/src`, space-separated) or omit names for the full suite.
  It uses the heavy slot and a disposable copy of the nightly seed. Never let
  tests write to preview data, a shared dev volume, or production.
- For schema changes, cover a second startup and old data in
  `server/src/migrations.test.ts`. Both releases share SQLite during handover.
- Other checks include client tests/lint/build and server `tsc --noEmit -p
  server/tsconfig.json`.
- Measure before optimizing; record results in `docs/performance.md`. Data that
  could break needs an admin Bugs category (`server/src/bugs.ts`) and a repair
  action where available.

## Branches

- `main` is production: every push deploys ufc.sh. `develop` collects finished
  features and is never deleted. Tasks branch from `develop`; PRs target it.
- **"Merge" / "merge to develop"** (a task PR): run `./tools/merge.sh PR` in
  the foreground (Bash timeout 600000). It updates the PR against `develop`,
  runs CI, squash-merges, and does all the cleanup below. Production is unchanged.
- **"Merge to main"** (a release): on `develop`, replace the entire changelog in
  `client/src/pages/InfoPage.tsx` with the release date and a few short lines, push,
  then run `./tools/release.sh` in the foreground (Bash timeout 600000). It opens
  the `develop` → `main` PR, runs CI, merges with a **merge commit** (never
  squash), waits for `deploy-production`, and fast-forwards `develop` to `main`.
  It is released only when the script reports `Done`; fix or rerun a failure
  rather than reporting the merge as done.
- Merge and release share a lock. If interrupted after the release merge,
  rerun `./tools/release.sh` to verify deployment and finish the fast-forward.
  A cleanup warning after a task merge means preserve new work and inspect
  `./tools/status.sh`. Don't repeat a successful merge or its checks.
- A PR that already targets `main` (an urgent fix) is released the same way:
  changelog, CI, merge; then bring `develop` up to `main`.

## Finish

- Commit, push (`git push -u origin HEAD` on first push), and open a **draft PR**
  to `develop` without asking. Include the behavior changed, checks run, and
  remaining risks so another thread can resume. Report the PR, the preview URL,
  and what was verified.
- Pushes run no CI. CI runs when a draft PR is marked ready, and on `main`. Before
  marking ready, confirm the PR `headRefOid` matches local `HEAD`. To check a new
  revision: `gh pr ready --undo` then `gh pr ready`.
- Merge only when the user says so, and to `main` only when they say "merge to
  main". Production deploys after successful main checks. Never run
  `deploy/update.sh` unless asked.
- After a merge (`tools/merge.sh` does this): `./start stop`, release dev
  (`./deploy/dev-review.sh release BRANCH` on the VPS), remove the worktree, and
  delete the local/remote task branches (never `develop` or `main`).

## Secrets

- This repo is public. Use development credentials/data only. Never print or commit
  `.env*`, Clerk secrets, Tunnel credentials, or archive data. Previews read the
  main clone's ignored `.env.dev`; never `.env`.
