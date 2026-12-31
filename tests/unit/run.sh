#!/bin/bash
# Unit tests with plain gjs. All files go in a throwaway folder.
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
gjs -m "$here/test.js" "$SB"
