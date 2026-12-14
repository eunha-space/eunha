#!/usr/bin/env bash
# Releases eunha: `mise run release patch|minor|major`, or `current` to tag the
# version Cargo.toml already has (as for one published by hand).
#
# Bumps the semver half of Cargo.toml's `<semver>+mastodon.<x.y.z>` version,
# commits that to main, tags it `v<version>` and pushes both. The tag starts
# CI's releases: crates.io (crates.yml), the downloads and their GitHub release
# (downloads.yml), and the container image (container.yml). See
# docs/contributing/releasing.md for which half of the version to bump.
#
# It releases only main as origin has it, and only once CI has passed on that
# commit, so the release commit, which changes nothing but the version, is
# the one thing CI has not seen; crates.yml waits for CI on it before
# publishing.
set -euo pipefail

level=${1:-}
case "$level" in
  patch | minor | major | current) ;;
  *)
    echo "usage: mise run release patch|minor|major|current" >&2
    exit 2
    ;;
esac

cd "$(git rev-parse --show-toplevel)"

if [ "$(git symbolic-ref --short HEAD)" != main ]; then
  echo "release from main" >&2
  exit 1
fi
if [ -n "$(git status --porcelain)" ]; then
  echo "the working tree has uncommitted changes" >&2
  exit 1
fi
git fetch --quiet origin main --tags
if [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
  echo "main is not origin/main; pull or push first" >&2
  exit 1
fi

if command -v gh > /dev/null; then
  head=$(git rev-parse HEAD)
  ci=$(gh run list --workflow ci.yml --commit "$head" --event push --limit 1 \
    --json status,conclusion --jq '.[0] | "\(.status) \(.conclusion)"' || true)
  if [ "$ci" != "completed success" ]; then
    echo "CI has not passed on ${head:0:7} (${ci:-no run}); release once it has" >&2
    exit 1
  fi
else
  echo "gh is not installed, so CI on this commit is not checked here;" \
    "the crates.io publish still waits for it" >&2
fi

version=$(sed -n 's/^version = "\(.*\)"$/\1/p' Cargo.toml | head -n 1)
semver=${version%%+*}
metadata=${version#*+}
IFS=. read -r major minor patch <<< "$semver"
case "$level" in
  major) semver="$((major + 1)).0.0" ;;
  minor) semver="$major.$((minor + 1)).0" ;;
  patch) semver="$major.$minor.$((patch + 1))" ;;
  current) ;;
esac
new="$semver+$metadata"
tag="v$new"

if git rev-parse --quiet --verify "refs/tags/$tag" > /dev/null; then
  echo "$tag exists already" >&2
  exit 1
fi

if [ "$level" = current ]; then
  echo "Tag $(git rev-parse --short HEAD) as $tag and push the tag."
else
  echo "Release $version -> $new: commit to main, tag $tag, push both."
fi
read -r -p "Go ahead? [y/N] " answer
[ "$answer" = y ] || [ "$answer" = Y ] || exit 1

if [ "$level" != current ]; then
  # Only the [package] version, which is the first `version =` line.
  awk -v new="$new" '!done && /^version = "/ { print "version = \"" new "\""; done = 1; next } { print }' \
    Cargo.toml > Cargo.toml.new
  mv Cargo.toml.new Cargo.toml
  cargo update --workspace --offline --quiet 2> /dev/null || cargo update --workspace --quiet
  git add Cargo.toml Cargo.lock
  git commit --quiet -m "Release eunha $semver" -m "Implements Mastodon ${metadata#mastodon.}."
fi

git tag -a "$tag" -m "eunha $semver (Mastodon ${metadata#mastodon.})"
if [ "$level" = current ]; then
  git push origin "refs/tags/$tag"
else
  git push --atomic origin main "refs/tags/$tag"
fi
echo "Pushed $tag. crates.io publishes once CI passes on it."
