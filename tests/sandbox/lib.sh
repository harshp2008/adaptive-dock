# Shared by the sandbox scripts. Source it, then call sandbox_new.
#
# A sandbox is a fresh /tmp/w11c-sandbox.XXXXXX folder with its own HOME, D-Bus,
# dconf, config, data and runtime folders. It is removed on exit (set KEEP=1 to
# keep it). Nothing is installed into your session and your settings are not
# written. Dash to Dock is copied (read only) from your extensions folder; set
# DTD_DIR to use another copy. AD_SRC picks another copy of the extension, for
# example an older commit to compare against.
#
# The sandbox has no way out to the web: GNOME Shell would otherwise ask
# extensions.gnome.org for updates, sending the extension ids.

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
UUID="adaptive-dock@harsh.patel"
DTD_UUID="dash-to-dock@micxgx.gmail.com"
DTD_DIR="${DTD_DIR:-$HOME/.local/share/gnome-shell/extensions/$DTD_UUID}"
AD_SRC="${AD_SRC:-$REPO/extension/$UUID}"
REAL_HOME="$HOME"
SB=""

real_state_sum() {
    cat "$REAL_HOME/.config/dock-monitor-app-states.json" "$REAL_HOME/.config/dock-app-states.json" 2>/dev/null | sha256sum
}

real_dconf_sum() {
    sha256sum "$REAL_HOME/.config/dconf/user" 2>/dev/null
}

# Processes that belong to this sandbox: their environment points into it.
sandbox_pids() {
    local p
    for p in /proc/[0-9]*; do
        [ -r "$p/environ" ] && [ -O "$p" ] || continue
        if tr '\0' '\n' 2>/dev/null < "$p/environ" | grep -qx "XDG_RUNTIME_DIR=$SB/runtime"; then
            echo "${p#/proc/}"
        fi
    done
}

sandbox_cleanup() {
    [ -n "$SB" ] && [ -d "$SB" ] || return 0
    local pids m
    pids="$(sandbox_pids)"
    if [ -n "$pids" ]; then
        # shellcheck disable=SC2086
        kill $pids 2>/dev/null
        sleep 1
        pids="$(sandbox_pids)"
        # shellcheck disable=SC2086
        [ -n "$pids" ] && kill -9 $pids 2>/dev/null
    fi
    # A portal or gvfs started inside the sandbox may have mounted a FUSE folder.
    for m in $(findmnt -rn -o TARGET | grep -F "$SB/"); do
        fusermount3 -u "$m" 2>/dev/null || fusermount -u "$m" 2>/dev/null
    done
    if [ "${KEEP:-0}" = 1 ]; then
        echo "sandbox kept: $SB"
    elif findmnt -rn -o TARGET | grep -qF "$SB"; then
        echo "sandbox NOT removed, something is still mounted under $SB" >&2
    else
        rm -rf -- "$SB"
    fi
}

# Make the folders and copy the two extensions in.
sandbox_new() {
    [ -d "$DTD_DIR" ] || { echo "Dash to Dock not found at $DTD_DIR (set DTD_DIR)" >&2; exit 2; }
    SB="$(mktemp -d /tmp/w11c-sandbox.XXXXXX)" || exit 2
    trap sandbox_cleanup EXIT
    trap 'exit 130' INT TERM
    mkdir -p "$SB"/home "$SB"/data/gnome-shell/extensions "$SB"/config "$SB"/cache "$SB"/state "$SB"/runtime
    chmod 700 "$SB/runtime"
    local ext="$SB/data/gnome-shell/extensions"
    cp -a "$DTD_DIR" "$ext/$DTD_UUID"
    cp -a "$AD_SRC" "$ext/$UUID"
    glib-compile-schemas "$ext/$UUID/schemas" || exit 2
}

# Run a command with the sandbox environment on a private D-Bus session.
# Extra VAR=value pairs may be given before "--".
sandbox_run() {
    local extra=()
    while [ "$1" != "--" ]; do extra+=("$1"); shift; done
    shift
    env -i HOME="$SB/home" USER="${USER:-sandbox}" PATH="$PATH" LANG="${LANG:-C.UTF-8}" \
        XDG_DATA_HOME="$SB/data" XDG_CONFIG_HOME="$SB/config" XDG_CACHE_HOME="$SB/cache" \
        XDG_STATE_HOME="$SB/state" XDG_RUNTIME_DIR="$SB/runtime" \
        XDG_DATA_DIRS="/usr/local/share:/usr/share" \
        http_proxy=http://127.0.0.1:9 https_proxy=http://127.0.0.1:9 \
        SB="$SB" "${extra[@]}" \
        dbus-run-session -- "$@"
}
