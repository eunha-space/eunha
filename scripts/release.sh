#!/usr/bin/env bash
# Releases a commit of main by hand: `mise run release [<commit>]`, the newest
# commit of main when none is named. eunha space releases one every week
# on its own; this is for a release outside that, such as a security fix.
#
# It runs the Tag release workflow (.github/workflows/tag-release.yml), which
# tags the commit with the version its Cargo.toml names, moves main on to the
# next minor version, and starts the workflows a tag starts: crates.io
# (crates.yml), the downloads and their GitHub release (downloads.yml), and
# the container image (container.yml). See docs/contributing/releasing.md.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

if ! command -v gh > /dev/null; then
  echo "the release runs on GitHub; install gh" >&2
  exit 1
fi

git fetch --quiet origin main --tags
sha=$(git rev-parse --verify "${1:-origin/main}^{commit}")
if ! git merge-base --is-ancestor "$sha" origin/main; then
  echo "${sha:0:8} is not on origin/main" >&2
  exit 1
fi

ci=$(gh run list --workflow ci.yml --commit "$sha" --event push --limit 1 \
  --json status,conclusion --jq '.[0] | "\(.status) \(.conclusion)"' || true)
if [ "$ci" != "completed success" ]; then
  echo "CI has not passed on ${sha:0:8} (${ci:-no run}); release once it has" >&2
  exit 1
fi

version=$(git show "$sha:Cargo.toml" | sed -n 's/^version = "\(.*\)"$/\1/p' | head -n 1)
if git rev-parse --quiet --verify "refs/tags/v$version" > /dev/null; then
  echo "v$version exists already; release a commit made after it" >&2
  exit 1
fi

echo "Release ${sha:0:8} ($(git log -1 --format=%s "$sha")) as v$version."
read -r -p "Go ahead? [y/N] " answer
[ "$answer" = y ] || [ "$answer" = Y ] || exit 1

gh workflow run tag-release.yml --ref main -f sha="$sha"
echo "Started the Tag release workflow: gh run list --workflow tag-release.yml"
