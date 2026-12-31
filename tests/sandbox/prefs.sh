#!/bin/bash
# Tests the settings window in a headless session with two virtual screens,
# inside a throwaway sandbox (see lib.sh).
#
# Usage: tests/sandbox/prefs.sh
# AD_OUT=dir   copy the screenshots and logs there
# KEEP=1       keep the sandbox folder
set -u
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

STATE_BEFORE="$(real_state_sum)"
DCONF_BEFORE="$(real_dconf_sum)"
sandbox_new
mkdir -p "$SB/shots"

sandbox_run HARNESS="$REPO/tests/sandbox/prefs-harness.js" UUID="$UUID" -- bash -c '
    set -u
    dconf write /org/gnome/shell/disable-user-extensions true
    # Listed as enabled (but not loaded) so the window shows no dock warning.
    dconf write /org/gnome/shell/enabled-extensions "[\"dash-to-dock@micxgx.gmail.com\"]"
    dconf write /org/gnome/shell/welcome-dialog-last-shown-version "\"999\""
    dconf write /org/gnome/mutter/dynamic-workspaces false
    dconf write /org/gnome/desktop/wm/preferences/num-workspaces 4
    dconf write /org/gnome/desktop/interface/enable-animations false
    gnome-shell --headless --wayland --no-x11 --virtual-monitor 1920x1600 --virtual-monitor 1280x800 >> "$SB/shell.log" 2>&1 &
    SHELL_PID=$!
    for i in $(seq 1 60); do
        sleep 1
        [ -S "$XDG_RUNTIME_DIR/wayland-0" ] && break
    done
    sleep 3
    EXT="$XDG_DATA_HOME/gnome-shell/extensions/$UUID"
    # ExtensionPreferences pulls in typelibs private to GNOME Shell.
    SHELL_LIB=/usr/lib/gnome-shell
    GI_TYPELIB_PATH="$SHELL_LIB:$SHELL_LIB/girepository-1.0" LD_LIBRARY_PATH="$SHELL_LIB" \
    WAYLAND_DISPLAY=wayland-0 GDK_BACKEND=wayland GSK_RENDERER=cairo GSETTINGS_SCHEMA_DIR="$EXT/schemas" \
        timeout 150 gjs -m "$HARNESS" "$EXT" "$SB/shots" > "$SB/harness.log" 2>&1
    echo $? >> "$SB/harness.rc"
    kill $SHELL_PID 2>/dev/null; sleep 2; kill -9 $SHELL_PID 2>/dev/null
    true
' >> "$SB/session.log" 2>&1

cat "$SB/harness.log" 2>/dev/null
RC="$(cat "$SB/harness.rc" 2>/dev/null || echo 1)"
PROBLEMS="$(grep -cE 'JS ERROR|JS WARNING.*adaptive|Gtk-CRITICAL|Adw-CRITICAL|GLib-GObject-CRITICAL|Adaptive Dock: ' "$SB/harness.log" 2>/dev/null)"
echo "errors or warnings from the settings window: ${PROBLEMS:-unknown}"
[ "${PROBLEMS:-1}" = 0 ] || RC=1
if [ -n "${AD_OUT:-}" ]; then
    mkdir -p "$AD_OUT"
    cp "$SB"/shots/*.png "$SB"/harness.log "$SB"/shell.log "$AD_OUT"/ 2>/dev/null
fi
echo "real dconf unchanged: $([ "$(real_dconf_sum)" = "$DCONF_BEFORE" ] && echo yes || echo 'NO (your live session also writes this file)')"
echo "real rule files unchanged: $([ "$(real_state_sum)" = "$STATE_BEFORE" ] && echo yes || echo NO)"
exit "$RC"
