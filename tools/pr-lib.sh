# Shared by tools/merge.sh and tools/release.sh. Source it; don't run it.
set -euo pipefail
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
# Work from the main clone: merge.sh deletes the task worktree it may run from.
clone="$(dirname -- "$(git -C "$here" rev-parse --path-format=absolute --git-common-dir)")"
repo=$clone
cd "$clone"
gh_repo="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"

say() { printf '%s %s\n' "$(date +%H:%M:%S)" "$*"; }
die() { say "STOP: $*" >&2; exit 1; }
fetch() { flock -w 600 "${UFC_GIT_LOCK:-/tmp/ufcsh-git-fetch.lock}" git -C "$repo" fetch -q --prune origin; }

# Waits until GitHub reports SHA as the PR's head (it can lag a push).
wait_head() {
  local pr=$1 sha=$2 i
  for i in $(seq 30); do
    [[ "$(gh pr view "$pr" --json headRefOid --jq .headRefOid)" == "$sha" ]] && return 0
    sleep 2
  done
  die "PR #$pr head is not $sha"
}

# Only one local task may advance develop or main at a time. Other threads
# can still fetch, test and push their own branches throughout CI.
exec 7>"$clone/.git/ufcsh-integration.lock"
flock -n 7 || die "another merge or release is running; retry after it finishes"

# The same SHA can have checks from other workflows or an earlier ready event.
# Match this workflow and PR, and require its actual checks job to have passed.
pr_run() {
  gh api "repos/$gh_repo/actions/workflows/ci.yml/runs?event=pull_request&head_sha=$2" |
    jq -r --argjson pr "$1" '.workflow_runs | map(select(any(.pull_requests[]; .number == $pr))) |
      first // empty | "\(.id) \(.status) \(.conclusion) \(.html_url)"'
}

ensure_ci() {
  local pr=$1 sha=$2 run previous="" start=$SECONDS
  run="$(pr_run "$pr" "$sha")"
  if [[ "$(gh pr view "$pr" --json isDraft --jq .isDraft)" == true ]]; then
    previous="${run%% *}"
    gh pr ready "$pr" >/dev/null
    say "Marked #$pr ready; CI started"
  elif [[ -z $run ]]; then
    gh pr ready --undo "$pr" >/dev/null
    gh pr ready "$pr" >/dev/null
    say "Restarted CI on #$pr"
  fi
  while :; do
    run="$(pr_run "$pr" "$sha")"
    if [[ -n $run && ${run%% *} != "$previous" ]]; then
      if [[ $run == *" completed "* ]]; then
        [[ $run == *" completed success "* ]] || die "CI failed on #$pr: ${run##* }"
        [[ "$(gh run view "${run%% *}" --json jobs --jq '.jobs[] | select(.name == "checks") | .conclusion')" == success ]] ||
          die "CI did not pass on #$pr: ${run##* }"
        say "CI passed on #$pr"
        return
      fi
    elif (( SECONDS - start > 120 )); then
      die "no CI run appeared on #$pr after 2 minutes"
    fi
    (( SECONDS - start < 900 )) || die "CI on #$pr still running after 15 minutes"
    sleep 5
  done
}

# Fast-forwards the main clone's develop checkout when it is clean.
refresh_clone() {
  [[ "$(git -C "$clone" branch --show-current)" == develop ]] || return 0
  git -C "$clone" diff --quiet HEAD 2>/dev/null || { say "Main clone has local edits; left as is"; return 0; }
  git -C "$clone" merge -q --ff-only origin/develop 2>/dev/null || true
}
