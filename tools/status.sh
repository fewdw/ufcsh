#!/usr/bin/env bash
# Read-only handoff for a new or returning thread. Never print credentials,
# archive contents or preview URLs, even when a worktree is dirty.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
seed="${TS_SEED_DIR:-$HOME/.local/share/ufcsh/dev-seed}"
printf 'Local disk: %s free\n' "$(df -h --output=avail . | tail -1 | xargs)"
if [[ -s $seed/ufc.db && -s $seed/scoring.db ]]; then
  printf 'Development seed: %s\n' "$(date -r "$seed/ufc.db" '+%F %R %Z')"
else
  echo 'Development seed missing or incomplete. Run ./tools/refresh-seed.sh.'
fi
if [[ -f ${UFC_HEAVY_LOCK:-/tmp/ufcsh-heavy.lock} ]] &&
   ! flock -n "${UFC_HEAVY_LOCK:-/tmp/ufcsh-heavy.lock}" true; then
  echo 'Heavy job slot in use.'
fi
if [[ -z ${UFC_HEAVY_LOCK:-} && -f /tmp/ufcsh-heavy-extra.lock ]] &&
   ! flock -n /tmp/ufcsh-heavy-extra.lock true; then
  echo 'Second development slot in use.'
fi
printf 'Last fetched: main %s, develop %s\n' "$(git rev-parse --short origin/main)" "$(git rev-parse --short origin/develop)"
git log --no-merges --format='  %h %s' -8 origin/main..origin/develop
if ! prs=$(gh pr list --base develop --state all --limit 100 --json number,state,isDraft,headRefName,headRefOid,isCrossRepository); then
  echo 'PR status unavailable.' >&2
  prs='[]'
fi
printf '\n%-32s %-9s %-9s %-19s %s\n' 'Task' 'HEAD' 'Files' 'Develop PR' 'Preview'
git worktree list --porcelain | while IFS= read -r line; do
  case $line in
    "worktree "*) tree=${line#worktree } ;;
    "branch refs/heads/"*)
      branch=${line#branch refs/heads/}
      [[ $branch == */* ]] || continue
      sha=$(git -C "$tree" rev-parse HEAD)
      files=clean
      [[ -z $(git -C "$tree" status --porcelain) ]] || files=edited
      pr=$(jq -r --arg b "$branch" --arg sha "$sha" '
        map(select(.headRefName == $b and (.isCrossRepository | not))) | max_by(.number) |
        if . == null then "unknown"
        else "#\(.number) " + (if .state == "OPEN" and .isDraft then "DRAFT" else .state end)
          + (if .headRefOid == $sha then "" else " differs" end) end' <<<"$prs")
      preview=-
      if [[ -f $tree/.local-preview/port ]]; then
        preview=stopped
        if systemctl --user is-active --quiet "ufcsh-${tree##*/}"; then preview="port $(<"$tree/.local-preview/port")"; fi
      fi
      printf '%-32s %-9s %-9s %-19s %s\n' "$branch" "${sha:0:8}" "$files" "$pr" "$preview" ;;
  esac
done
