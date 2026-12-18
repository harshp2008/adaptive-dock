#!/bin/bash
# Runs Adaptive Dock in a headless gnome-shell with two virtual monitors and
# its own D-Bus, dconf, config and runtime folders under /tmp/adsandbox.
# Your real session, settings and rule files are not touched; the script checks
# that your real dconf database did not change.
#
# Usage: tests/sandbox/run.sh            (results in /tmp/adsandbox/state/adtest/results.json)
set -u
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
SB=/tmp/adsandbox
REAL_DCONF="$HOME/.config/dconf/user"
REAL_CFG_SUM=$(cat "$HOME/.config/dock-monitor-app-states.json" "$HOME/.config/dock-app-states.json" 2>/dev/null | sha256sum)
REAL_DCONF_SUM=$(sha256sum "$REAL_DCONF" 2>/dev/null)

rm -rf "$SB"
mkdir -p "$SB"/data/gnome-shell/extensions "$SB"/config "$SB"/cache "$SB"/state "$SB"/runtime
chmod 700 "$SB/runtime"

EXT="$SB/data/gnome-shell/extensions"
cp -a "$HOME/.local/share/gnome-shell/extensions/dash-to-dock@micxgx.gmail.com" "$EXT/"
cp -a "$REPO/extension/adaptive-dock@harsh.patel" "$EXT/"
glib-compile-schemas "$EXT/adaptive-dock@harsh.patel/schemas"
cp -a "$REPO/tests/sandbox/adaptive-dock-test@harsh.patel" "$EXT/"

DTD_DUMP="${DTD_DUMP:-$HOME/.local/share/adaptive-dock-backups/2026-12-19-pre-per-screen/dash-to-dock.dconf}"
AD_DUMP="${AD_DUMP:-$HOME/.local/share/adaptive-dock-backups/2026-12-19-pre-per-screen/adaptive-dock.dconf}"

env -i HOME="$HOME" USER="$USER" PATH="$PATH" LANG="${LANG:-C.UTF-8}" \
    XDG_DATA_HOME="$SB/data" XDG_CONFIG_HOME="$SB/config" XDG_CACHE_HOME="$SB/cache" \
    XDG_STATE_HOME="$SB/state" XDG_RUNTIME_DIR="$SB/runtime" \
    XDG_DATA_DIRS="/usr/local/share:/usr/share" \
    ADTEST_WIN_JS="$REPO/tests/sandbox/win.js" \
    SB="$SB" DTD_DUMP="$DTD_DUMP" AD_DUMP="$AD_DUMP" \
    dbus-run-session -- bash -c '
        set -u
        [ -f "$DTD_DUMP" ] && dconf load /org/gnome/shell/extensions/dash-to-dock/ < "$DTD_DUMP"
        [ -f "$AD_DUMP" ] && dconf load /org/gnome/shell/extensions/adaptive-dock/ < "$AD_DUMP"
        dconf write /org/gnome/shell/enabled-extensions "[\"dash-to-dock@micxgx.gmail.com\", \"adaptive-dock@harsh.patel\", \"adaptive-dock-test@harsh.patel\"]"
        dconf write /org/gnome/shell/disable-user-extensions false
        dconf write /org/gnome/shell/welcome-dialog-last-shown-version "\"999\""
        dconf write /org/gnome/mutter/dynamic-workspaces false
        dconf write /org/gnome/desktop/wm/preferences/num-workspaces 4
        echo "sandbox dconf db: $(ls "$XDG_CONFIG_HOME/dconf/")"
        gnome-shell --headless --wayland --no-x11 --virtual-monitor 1920x1080 --virtual-monitor 1280x800 > "$SB/shell.log" 2>&1 &
        SHELL_PID=$!
        R="$SB/state/adtest/results.json"
        for i in $(seq 1 240); do
            sleep 1
            if [ -f "$R" ] && grep -q "\"done\": true" "$R"; then break; fi
            kill -0 $SHELL_PID 2>/dev/null || { echo "shell exited early"; break; }
        done
        kill $SHELL_PID 2>/dev/null; sleep 2; kill -9 $SHELL_PID 2>/dev/null
        pkill -f "win.js test\." 2>/dev/null
        true
    ' > "$SB/session.log" 2>&1

echo "real dconf unchanged: $([ "$(sha256sum "$REAL_DCONF" 2>/dev/null)" = "$REAL_DCONF_SUM" ] && echo yes || echo NO)"
echo "real rule files unchanged: $([ "$(cat "$HOME/.config/dock-monitor-app-states.json" "$HOME/.config/dock-app-states.json" 2>/dev/null | sha256sum)" = "$REAL_CFG_SUM" ] && echo yes || echo NO)"
R="$SB/state/adtest/results.json"
if [ -f "$R" ]; then
    python3 -c "
import json,sys
d=json.load(open('$R'))
p=sum(r['ok'] for r in d['results']); n=len(d['results'])
for r in d['results']: print(('PASS ' if r['ok'] else 'FAIL ')+r['name']+(' '+r['detail'] if r['detail'] and not r['ok'] else ''))
print(f'{p}/{n} passed, done={d[\"done\"]}')
for l in d['log']:
    if not l.startswith(('PASS','FAIL')): print('  log:', l[:300])
"
else
    echo "no results; last shell log lines:"; tail -40 "$SB/shell.log"
fi
