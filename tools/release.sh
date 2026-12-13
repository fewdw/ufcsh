#!/usr/bin/env bash
# "Merge to main" in one step, after the release changelog is pushed to
# develop: opens (or reuses) the develop → main PR, runs CI, merges it with a
# merge commit, waits for deploy-production, and fast-forwards develop to main.
# Usage: ./tools/release.sh
[[ $# == 0 ]] || { echo 'Usage: ./tools/release.sh' >&2; exit 2; }
source "$(dirname -- "${BASH_SOURCE[0]}")/pr-lib.sh"
fetch

changelog() {
  git show "$1:client/src/pages/InfoPage.tsx" | sed -n '/<Section id="changelog">/,/<\/Section>/p'
}

main="$(git rev-parse origin/main)"
head="$(git rev-parse origin/develop)"
if [[ $main == "$head" ]]; then
  say "develop has nothing new for main"
  exit 0
elif [[ "$(git rev-parse --verify -q "$main^2")" == "$head" ]] && git diff --quiet "$head" "$main"; then
  # Interrupted after the release merge. Check that exact deployment before
  # advancing develop, without creating another PR or triggering another push.
  merged=$main
  say "Resuming release $merged; waiting for deploy-production"
else
  git merge-base --is-ancestor "$main" "$head" ||
    die "main has commits develop lacks; bring develop up to main first"
  notes="$(changelog "$head")"
  [[ -n $notes && $notes != "$(changelog "$main")" ]] ||
    die "replace the changelog in client/src/pages/InfoPage.tsx, push, rerun"

  pr="$(gh pr list --base main --head develop --state open --json number --jq '.[0].number // empty')"
  if [[ -z $pr ]]; then
    body="$(git -C "$repo" log --no-merges --format='- %s' origin/main..origin/develop)"
    url="$(gh pr create --draft --base main --head develop --title "Release: $(date '+%B %-d')" \
      --body "$body")"
    pr="${url##*/}"
    say "Opened release PR $url"
  else
    say "Using open release PR #$pr"
  fi

  wait_head "$pr" "$head"
  ensure_ci "$pr" "$head"
  fetch
  [[ "$(git rev-parse origin/main)" == "$main" ]] || die "main changed during CI; review before releasing"
  merged="$(gh api -X PUT "repos/$gh_repo/pulls/$pr/merge" -f merge_method=merge -f sha="$head" --jq .sha)" ||
    die "GitHub refused the merge"
  say "Merged #$pr into main ($merged); waiting for deploy-production"
fi

start=$SECONDS
while :; do
  run="$(gh run list --workflow ci.yml --branch main --event push --commit "$merged" --json databaseId,status,conclusion,url \
    --jq '.[0] // empty | "\(.databaseId) \(.status) \(.conclusion) \(.url)"')"
  [[ "$run" == *" completed "* ]] && break
  (( SECONDS - start < 1200 )) || die "main's CI still not finished after 20 minutes: ${run##* }"
  sleep 10
done
deploy="$(gh run view "${run%% *}" --json jobs --jq '.jobs[] | select(.name == "deploy-production") | .conclusion')"
[[ $deploy == success ]] || die "deploy-production: ${deploy:-did not run}; ${run##* } (rerun or fix it)"
fetch
[[ "$(git rev-parse origin/main)" == "$merged" ]] || die "main moved since $merged; check the newer deployment"
say "deploy-production succeeded for $merged"
git -C "$repo" push -q origin "$merged:refs/heads/develop" || die "could not fast-forward develop to main"
fetch; refresh_clone
[[ "$(git rev-parse origin/main)" == "$merged" && "$(git rev-parse origin/develop)" == "$merged" ]] ||
  die "branches moved after deployment; check origin/main and origin/develop"
say "Done: develop and main are both at $merged"
