#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
export GIT_TERMINAL_PROMPT=0

BRANCH=$(git branch --show-current)
[[ -n "$BRANCH" ]] || { printf 'Aucune branche active.\n' >&2; exit 1; }

git add --all
if ! git diff --cached --quiet; then
  git commit -m "sync $(date +'%Y-%m-%d %H:%M:%S')"
fi
git push -u origin "$BRANCH"
