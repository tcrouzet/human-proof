#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
export GIT_TERMINAL_PROMPT=0
export GH_PROMPT_DISABLED=1

REPOSITORY=$(gh repo view --json nameWithOwner,defaultBranchRef)
REPO=$(jq -er '.nameWithOwner' <<< "$REPOSITORY")
BRANCH=$(jq -er '.defaultBranchRef.name' <<< "$REPOSITORY")
[[ "$(git branch --show-current)" == "$BRANCH" ]] || {
  printf 'Lance release.sh depuis la branche par défaut : %s\n' "$BRANCH" >&2
  exit 1
}

npm ci --ignore-scripts --no-audit --no-fund
git fetch --tags origin

CURRENT=$(jq -er '.version' manifest.json)
if git show-ref --verify --quiet "refs/tags/$CURRENT"; then
  npm version patch --no-git-tag-version --ignore-scripts
  node scripts/version-bump.cjs
fi
TAG=$(jq -er '.version' manifest.json)

npm test
./build.sh

git add --all
if ! git diff --cached --quiet; then
  git commit -m "Release $TAG"
fi
[[ -z "$(git status --porcelain)" ]] || { printf 'Arbre git non propre.\n' >&2; exit 1; }
git push -u origin "$BRANCH"

PUBLISHED=$(gh api "repos/$REPO/contents/manifest.json" --jq '.content | @base64d | fromjson')
jq -en --slurpfile local manifest.json --argjson published "$PUBLISHED" '$local[0] == $published' >/dev/null || {
  printf 'Publication arrêtée : les manifestes local et GitHub diffèrent.\n' >&2
  exit 1
}

git tag "$TAG"
git push origin "$TAG"
printf 'Release %s confiée à GitHub Actions : https://github.com/%s/actions\n' "$TAG" "$REPO"
