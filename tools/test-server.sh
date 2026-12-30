#!/usr/bin/env bash
# The runner copies the nightly snapshot before SQLite opens it.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
export UFC_TEST_SEED="${TS_SEED_DIR:-$HOME/.local/share/ufcsh/dev-seed}/ufc.db"
[[ -s "$UFC_TEST_SEED" ]] || { echo 'Missing development seed. Run ./tools/refresh-seed.sh first.' >&2; exit 1; }
# Reuse compiled modules across isolated test processes, never their state.
export NODE_COMPILE_CACHE="${NODE_COMPILE_CACHE:-$PWD/server/node_modules/.cache/node}"
exec ./tools/heavy.sh node server/src/test-runner.ts "$@"
