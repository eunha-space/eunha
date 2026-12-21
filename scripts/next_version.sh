#!/usr/bin/env bash
# Starts the next minor version on the working tree: `0.2.0+mastodon.5.0.4`
# becomes `0.3.0+mastodon.5.0.4` in Cargo.toml's [package] and in eunha's
# entry in Cargo.lock, without asking cargo, so that the release workflow
# needs no Rust toolchain. Prints the new version.
#
# Main's Cargo.toml always names the release still to come: tagging a commit
# releases the version it carries, and this moves main on to the next one.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

version=$(sed -n 's/^version = "\(.*\)"$/\1/p' Cargo.toml | head -n 1)
semver=${version%%+*}
metadata=${version#*+}
if [ "$metadata" = "$version" ]; then
  echo "Cargo.toml's version $version has no +mastodon metadata" >&2
  exit 1
fi
IFS=. read -r major minor _ <<< "$semver"
new="$major.$((minor + 1)).0+$metadata"

# Only the [package] version, which is the first `version =` line.
awk -v new="$new" '!done && /^version = "/ { print "version = \"" new "\""; done = 1; next } { print }' \
  Cargo.toml > Cargo.toml.new
mv Cargo.toml.new Cargo.toml

# The line after `name = "eunha"` in the lock file is its version.
awk -v new="$new" '
  after { if (/^version = "/) { print "version = \"" new "\""; after = 0; next } after = 0 }
  /^name = "eunha"$/ { after = 1 }
  { print }
' Cargo.lock > Cargo.lock.new
mv Cargo.lock.new Cargo.lock

if ! grep -qx "version = \"$new\"" Cargo.lock; then
  echo "eunha's entry in Cargo.lock was not found" >&2
  exit 1
fi
echo "$new"
