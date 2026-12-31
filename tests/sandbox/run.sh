#!/bin/bash
# Runs Adaptive Dock in a headless gnome-shell inside a throwaway sandbox (see
# lib.sh) and prints the checks made by the test driver extension.
#
# Usage: tests/sandbox/run.sh [scenario ...]
#   two     two virtual monitors, per-screen behaviour (experiment 07)
#   upgrade two virtual monitors, first start over single-screen rule files
#   legacy  two virtual monitors with per-monitor isolation off
#   zero    no monitor at all
#   usage   two virtual monitors, the usage log and suggestions (experiment 10)
#   open    GNOME opens the settings window itself
# With no argument every scenario runs, one after the other.
#
# KEEP=1        keep the sandbox folders
# AD_OUT=dir    copy results and shell logs there
# DTD_DUMP=f    dconf dump to load for Dash to Dock (optional)
# AD_DUMP=f     dconf dump to load for Adaptive Dock (optional)
set -u
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

BACKUP="$REAL_HOME/.local/share/adaptive-dock-backups/2026-12-19-pre-per-screen"
DTD_DUMP="${DTD_DUMP:-$BACKUP/dash-to-dock.dconf}"
AD_DUMP="${AD_DUMP:-$BACKUP/adaptive-dock.dconf}"

run_scenario() {
    local scenario="$1" monitors
    case "$scenario" in
        two|upgrade|legacy|usage)  monitors="--virtual-monitor 1920x1080 --virtual-monitor 1280x800" ;;
        zero) monitors="" ;;
        open) monitors="--virtual-monitor 1920x1080 --virtual-monitor 1280x800" ;;
        *) echo "unknown scenario: $scenario" >&2; return 2 ;;
    esac

    sandbox_new
    cp -a "$REPO/tests/sandbox/adaptive-dock-test@harsh.patel" "$SB/data/gnome-shell/extensions/"
    if [ "$scenario" = zero ]; then
        # Old single-screen rules that must not move to a made-up screen.
        mkdir -p "$SB/config/dock-workspace-states"
        printf '%s' '{"test.Legacy":"hide"}' >> "$SB/config/dock-app-states.json"
        printf '%s' hide >> "$SB/config/dock-workspace-states/Workspace 1.state"
    elif [ "$scenario" = upgrade ]; then
        # What a user of the single-screen version has on disk.
        mkdir -p "$SB/config/dock-workspace-states"
        printf '%s' '{"test.Movie":"hide"}' >> "$SB/config/dock-app-states.json"
        printf '%s' hide >> "$SB/config/dock-workspace-states/Workspace 1.state"
    fi

    sandbox_run ADTEST_WIN_JS="$REPO/tests/sandbox/win.js" ADTEST_SCENARIO="$scenario" \
        DTD_DUMP="$DTD_DUMP" AD_DUMP="$AD_DUMP" MONITORS="$monitors" -- bash -c '
        set -u
        [ -f "$DTD_DUMP" ] && dconf load /org/gnome/shell/extensions/dash-to-dock/ < "$DTD_DUMP"
        [ -f "$AD_DUMP" ] && dconf load /org/gnome/shell/extensions/adaptive-dock/ < "$AD_DUMP"
        dconf write /org/gnome/shell/enabled-extensions "[\"dash-to-dock@micxgx.gmail.com\", \"adaptive-dock@harsh.patel\", \"adaptive-dock-test@harsh.patel\"]"
        dconf write /org/gnome/shell/disable-user-extensions false
        [ "$ADTEST_SCENARIO" = legacy ] && dconf write /org/gnome/shell/extensions/adaptive-dock/per-monitor-isolation false
        dconf write /org/gnome/shell/welcome-dialog-last-shown-version "\"999\""
        dconf write /org/gnome/mutter/dynamic-workspaces false
        dconf write /org/gnome/desktop/wm/preferences/num-workspaces 4
        # The Extensions service that shows the settings window is started by D-Bus.
        dbus-update-activation-environment WAYLAND_DISPLAY=wayland-0 GDK_BACKEND=wayland
        # shellcheck disable=SC2086
        gnome-shell --headless --wayland --no-x11 $MONITORS > "$SB/shell.log" 2>&1 &
        SHELL_PID=$!
        R="$SB/state/adtest/results.json"
        for i in $(seq 1 240); do
            sleep 1
            if [ -f "$R" ] && grep -q "\"done\": true" "$R"; then break; fi
            kill -0 $SHELL_PID 2>/dev/null || { echo "shell exited early"; break; }
        done
        kill $SHELL_PID 2>/dev/null; sleep 2; kill -9 $SHELL_PID 2>/dev/null
        true
    ' > "$SB/session.log" 2>&1

    local R="$SB/state/adtest/results.json" rc=1
    echo "== scenario: $scenario"
    if [ -f "$R" ]; then
        python3 -I - "$R" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
p = sum(r['ok'] for r in d['results'])
n = len(d['results'])
for r in d['results']:
    print(('PASS ' if r['ok'] else 'FAIL ') + r['name'] + (' ' + r['detail'] if r['detail'] and not r['ok'] else ''))
print(f'{p}/{n} passed, done={d["done"]}')
for line in d['log']:
    if not line.startswith(('PASS', 'FAIL')):
        print('  log:', line[:300])
sys.exit(0 if d['done'] and n > 0 and p == n else 1)
PY
        rc=$?
    else
        echo "no results; last shell log lines:"
        tail -40 "$SB/shell.log"
    fi
    local errors
    errors="$(grep -A12 'JS ERROR' "$SB/shell.log" | grep -c 'extensions/adaptive-dock@harsh\.patel/')"
    errors=$((errors + $(grep -cE 'Adaptive Dock: .*(failed|could not|error)' "$SB/shell.log")))
    # The settings window logs to the D-Bus session, not to the shell.
    errors=$((errors + $(grep -A12 'JS ERROR' "$SB/session.log" | grep -c 'extensions/adaptive-dock@harsh\.patel/')))
    echo "Adaptive Dock errors logged: $errors"
    [ "$errors" -eq 0 ] || rc=1
    if [ -n "${AD_OUT:-}" ]; then
        mkdir -p "$AD_OUT"
        cp "$R" "$AD_OUT/$scenario-results.json" 2>/dev/null
        cp "$SB/shell.log" "$AD_OUT/$scenario-shell.log" 2>/dev/null
    fi
    sandbox_cleanup
    SB=""
    return $rc
}

SCENARIOS=("$@")
[ ${#SCENARIOS[@]} -eq 0 ] && SCENARIOS=(two upgrade legacy zero usage open)

STATE_BEFORE="$(real_state_sum)"
DCONF_BEFORE="$(real_dconf_sum)"
RC=0
for s in "${SCENARIOS[@]}"; do
    run_scenario "$s" || RC=1
done
echo "real dconf unchanged: $([ "$(real_dconf_sum)" = "$DCONF_BEFORE" ] && echo yes || echo 'NO (your live session also writes this file)')"
echo "real rule files unchanged: $([ "$(real_state_sum)" = "$STATE_BEFORE" ] && echo yes || echo NO)"
exit $RC
