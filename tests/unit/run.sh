#!/bin/bash
# Unit tests with plain gjs. All files go in a throwaway folder.
# Usage: tests/unit/run.sh [test file name ...]   (no argument: all of them)
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SB="$(mktemp -d /tmp/w11c-sandbox.XXXXXX)" || exit 2
cleanup() {
    if findmnt -rn -o TARGET | grep -qF "$SB"; then
        echo "not removing $SB, something is mounted under it" >&2
    else
        rm -rf -- "$SB"
    fi
}
trap cleanup EXIT
files=("$@")
[ ${#files[@]} -gt 0 ] || files=(test usagelog suggest suggeststore)
rc=0
for name in "${files[@]}"; do
    echo "== $name"
    gjs -m "$here/$name.js" "$SB" || rc=1
done
exit "$rc"
