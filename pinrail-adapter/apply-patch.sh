#!/usr/bin/env sh
set -eu
if [ "$#" -ne 1 ]; then
  echo "usage: $0 /path/to/pinrail-v0.8.1" >&2
  exit 2
fi
repo=$1
patch=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/pinrail-0.8.1-deepseek-harness.patch
if git -C "$repo" apply --reverse --check "$patch" >/dev/null 2>&1; then
  echo "patch already applied" >&2
  exit 0
fi
git -C "$repo" apply --check "$patch"
git -C "$repo" apply "$patch"
echo "applied $patch"
