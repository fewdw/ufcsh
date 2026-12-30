#!/usr/bin/env bash
# Restore a private copy of a clean local install in a fresh worktree.
set -euo pipefail
[[ $# == 1 && ( $1 == client || $1 == server ) ]] || {
  echo 'Usage: ./tools/install.sh client|server' >&2; exit 2
}
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
if [[ ${UFC_HEAVY_LOCK_HELD:-0} != 1 ]]; then
  exec ./tools/heavy.sh ./tools/install.sh "$1"
fi
project=$1
install=(npm ci --prefix "$project" --no-audit --no-fund)
# Leave reinstalls and nonstandard npm configurations to npm itself.
if [[ -e $project/node_modules || -L $project/node_modules || -f $project/.npmrc ||
      -f .npmrc || -f $HOME/.npmrc || -n ${NODE_ENV:-} ]] ||
   compgen -e | grep -i '^npm_config_' >/dev/null; then
  exec "${install[@]}"
fi

# Local dependencies and lifecycle hooks can depend on files outside the key.
if ! runtime=$(node -e '
  const dir = "./" + process.argv[1];
  const { scripts = {}, workspaces } = require(dir + "/package.json");
  const { packages } = require(dir + "/package-lock.json");
  if (workspaces || Object.keys(scripts).some(s => /^(pre|post)?(install|prepare|dependencies)$|^prepublish$/.test(s))
      || Object.values(packages).some(p => p.link || p.resolved?.startsWith("file:")
          || (p.hasInstallScript && (!p.os || p.os.includes(process.platform))))) process.exit(1);
  console.log(process.version, process.platform, process.arch);
' "$project"); then
  exec "${install[@]}"
fi

cache="$(git rev-parse --path-format=absolute --git-common-dir)/ufcsh-deps"
mkdir -p -m 700 "$cache"
# A checkout may be generating a new snapshot while another is restoring it.
exec 7>"$cache/$project.lock"
flock 7
key=$({
  echo "$runtime"
  npm --version
  sha256sum "$project"/package{,-lock}.json
} | sha256sum | cut -d' ' -f1)
archive="$cache/$project-$key.tar"
if [[ -f $archive ]]; then
  # Extract beside the destination. A failed or interrupted restore must never
  # leave a partial install that passes the preview's lockfile check.
  mkdir -p .local-preview
  tmp=$(mktemp -d .local-preview/deps.XXXXXX)
  trap 'rm -rf "$tmp"' EXIT
  if tar -xmf "$archive" -C "$tmp" && [[ -s $tmp/node_modules/.package-lock.json ]]; then
    mv -T "$tmp/node_modules" "$project/node_modules"
    exit
  fi
  echo 'Could not restore local dependencies; running npm ci.' >&2
fi

"${install[@]}"
# Keep one uncompressed tar per project. No hard links to other worktrees.
rm -f "$cache/$project-"*.tar
if tar -cf "$cache/$project.tmp" -C "$project" node_modules; then
  mv "$cache/$project.tmp" "$archive"
else
  rm -f "$cache/$project.tmp"
fi
