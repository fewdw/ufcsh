#!/usr/bin/env bash
set -euo pipefail
[[ $# -gt 0 ]] || { echo 'Usage: tools/heavy.sh COMMAND [ARGS...]' >&2; exit 2; }
if [[ "${UFC_HEAVY_LOCK_HELD:-0}" == 1 ]]; then exec "$@"; fi
wait_seconds=${UFC_HEAVY_WAIT_SECONDS:-600}
minimum_kb=${UFC_HEAVY_MIN_AVAILABLE_KB:-2621440}
[[ $wait_seconds =~ ^[0-9]+$ && $minimum_kb =~ ^[0-9]+$ ]] || exit 2
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
parallel=false
# Don't run a build alongside an install in the same checkout. A custom lock
# (for example in an isolated test) owns its own serialization.
if [[ -f $root/.git && $root == */ufcsh-wt/* && -z ${UFC_HEAVY_LOCK:-} ]]; then
  exec 6<"$root"
  flock -w "$wait_seconds" 6 || { echo 'Timed out waiting for this worktree.' >&2; exit 1; }

  # Only large development hosts with systemd and standard memory limits.
  if [[ -z ${UFC_HEAVY_MEMORY_MAX:-} && -z ${UFC_HEAVY_MIN_AVAILABLE_KB:-} ]] &&
     (( $(nproc) >= 4 )) &&
     awk '/^MemTotal:/ { enough = $2 >= 16000000 } END { exit !enough }' /proc/meminfo &&
     systemctl --user show-environment >/dev/null 2>&1; then
    exec 5>/tmp/ufcsh-heavy-extra.lock
    parallel=true
  fi
fi

exec 8>"${UFC_HEAVY_LOCK:-/tmp/ufcsh-heavy.lock}"
announced=0
while ! flock -n 8; do
  if $parallel && (( $(awk '/^MemAvailable:/ {print $2}' /proc/meminfo) >= 5242880 )) &&
     flock -n 5; then
    minimum_kb=5242880
    echo 'Using the second development slot.' >&2
    break
  fi
  if (( !announced )); then
    echo 'Another heavy job is running; waiting for the shared slot.' >&2
    announced=1
  fi
  if (( SECONDS >= wait_seconds )); then
    echo "Timed out after ${SECONDS}s waiting for the shared slot; command did not start." >&2
    exit 1
  fi
  # Recheck the other slot while a long job holds the primary lock.
  delay=1
  if ! $parallel; then delay=$((wait_seconds - SECONDS)); fi
  if flock -w "$delay" 8; then break; fi
done
if (( announced )); then echo "Acquired the shared slot after ${SECONDS}s." >&2; fi
# Admission control is separate from each job's systemd memory cap.
deadline=$((SECONDS + wait_seconds))
announced=0
while [[ "$(awk '/^MemAvailable:/ { print $2 }' /proc/meminfo)" -lt "$minimum_kb" ]]; do
  if [[ "$announced" == 0 ]]; then
    echo 'Waiting for memory headroom before starting heavy work.' >&2
    announced=1
  fi
  (( SECONDS < deadline )) || { echo 'Insufficient memory; close idle sessions or retry later.' >&2; exit 1; }
  sleep 2
done
export UFC_HEAVY_LOCK_HELD=1
# A scope caps the command and its descendants, unlike NODE_OPTIONS.
# Docker builds have their own bounded builder because the daemon is outside it.
if $parallel || systemctl --user show-environment >/dev/null 2>&1; then
  exec systemd-run --user --scope --quiet -p "MemoryMax=${UFC_HEAVY_MEMORY_MAX:-2G}" -p MemorySwapMax=512M -- "$@"
fi
echo 'User systemd is unavailable; heavy work is serialized but has no process memory cap.' >&2
exec "$@"
