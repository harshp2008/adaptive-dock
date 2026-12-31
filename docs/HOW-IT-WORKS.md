# How Adaptive Dock Works

This document explains the runtime logic, configuration files, GSettings keys, and edge cases in `extension/adaptive-dock@harsh.patel/` (version `2` in `metadata.json`).

## Architecture

| File (in the extension folder) | Runs in | Job |
| --- | --- | --- |
| `extension.js` | GNOME Shell | Listens to focus, workspace, window, screen and settings changes; decides each screen; handles the shortcuts and on-screen messages |
| `perscreen.js` | GNOME Shell | Sets one dock at a time by hooking each Dash to Dock dock object |
| `prefs.js` | Settings window | `General`, `Apps` and `Workspaces` pages |
| `prefs-screens.js` | Settings window | The screen list, per-screen defaults and "Screens not connected" |
| `monitorkey.js` | both | The name a screen's rules are saved under |
| `screenstore.js` | both | Reading and writing the rule files |
| `screenrecords.js` | both | When each screen was last seen; removing and restoring old records |
| `usagelog.js` | both | The usage log: writing (Shell), reading and clearing (settings window) |
| `suggest.js` | settings window | Suggestions and per-app totals from the log; no file access |
| `suggeststore.js` | settings window | Accept, Not now, Dismiss, with undo and redo; decisions and wishes files |
| `prefs-suggestions.js` | settings window | The `Suggestions` page |
| `schemas/*.gschema.xml` | both | The 24 GSettings keys |

## Finding the Dock

`_getDockSettings()` (in both `extension.js` and `prefs.js`) looks for schemas in this order:

1. Default `Gio.SettingsSchemaSource` for `org.gnome.shell.extensions.dash-to-dock`, then `org.gnome.shell.extensions.ubuntu-dock`.
2. Custom schema directories under:
   - `$XDG_DATA_HOME/gnome-shell/extensions/dash-to-dock@micxgx.gmail.com/schemas`
   - `$XDG_DATA_HOME/gnome-shell/extensions/ubuntu-dock@ubuntu.com/schemas`
   - `/usr/share/gnome-shell/extensions/dash-to-dock@micxgx.gmail.com/schemas`
   - `/usr/share/gnome-shell/extensions/ubuntu-dock@ubuntu.com/schemas`

If neither schema is found, `enable()` logs `Adaptive Dock: Dash to Dock / Ubuntu Dock not found` and returns early.

## Setting the Docks

The extension writes two Dash to Dock keys: `dock-fixed = false`, and, when it drives all screens at once, `intellihide` (`true` = shown, dodging windows; `false` = hidden). Each is written only if it exists and differs. It does **not** overwrite `autohide` or `require-pressure-to-show`: the settings window binds its "Reveal dock at screen edge" and "Require pressure to reveal" switches straight to them, along with `pressure-threshold`, `show-delay`, `hide-delay`, `animation-time`, `autohide-in-fullscreen` and `show-dock-urgent-notify`.

**Per screen** (`per-monitor-isolation` on): Dash to Dock reads one global `intellihide` for every dock. `perscreen.js` imports Dash to Dock's exported `dockManager`, wraps `_updateVisibilityMode` on each dock object (never the shared prototype) and puts that screen's value back after the original runs. A dock that is "always visible" or manually hidden in Dash to Dock is left alone.

**Fallback**: if `dockManager` or anything else the bridge needs is missing, the global `intellihide` key is written for the focused screen only, so all docks follow it.

With `per-monitor-isolation` off the bridge is removed from every dock and the global key is used.

## Screen Names

`monitorkey.js` names a screen's rules:

- built-in panels (`eDP`, `LVDS`, `DSI`) use the connector, such as `eDP-1`;
- other screens use `<vendor>-<product>`, such as `USC-UScreen`, because virtual and USB display connectors change between sessions;
- when two identical screens are connected, the one with the lowest serial keeps the plain name and the others get `-<serial>`.

Names come from Mutter's `DisplayConfig.GetCurrentState`, asked asynchronously and retried up to 10 times. Until it answers, nothing is migrated and no per-screen rule is saved. With no screen at all, nothing is decided or written.

## Window Filtering & App Rule Matching

`_getFocusAppWindow()` ignores `global.display.focus_window` when:

- no window is focused,
- `win.skip_taskbar` is true,
- `win.get_window_type()` is `Meta.WindowType.DESKTOP` or `Meta.WindowType.DOCK`, or
- `_getWindowIdentifiers(win)` returns an empty array.

`_getWindowIdentifiers(win)` collects unique non-empty values (stripping trailing `.desktop`, excluding `'gjs'` case-insensitively) in order:

1. `Shell.WindowTracker.get_window_app(win).get_id()`
2. `win.get_wm_class()`
3. `win.get_wm_class_instance()`
4. `win.get_gtk_application_id()`
5. `win.get_sandboxed_app_id()`

App rules are looked up in the screen's entry of `dock-monitor-app-states.json` (`_resolveMonitorAppState`), or in `dock-app-states.json` with isolation off (`_resolveAppState`). Both use `resolveApp` in `screenstore.js`, which the suggestions use too:

1. Exact key match for each identifier in order.
2. Fallback case-insensitive substring match (`lowerId.includes(lowerKey) || lowerKey.includes(lowerId)`).
3. Otherwise returns `'none'`.

## Visibility Precedence (`_apply`)

1. **Focus-loss deferral**: with no app window focused (and not forced), `_apply()` waits 300 ms, so launchers and popups do not flicker the dock.
2. **De-duplication**: skipped if nothing that matters changed (workspace, the workspaces-on-main-only flag, the focused screen, and the window each screen follows).
3. **Per screen** (`_decideMonitor`), in this order:
   1. **Bypass** app rule: keep that screen's last state.
   2. **Session override** for the window or app (only when `remember-session-state` is on; `per-window-apps`, `per-app-apps` and `remember-per-window` pick which).
   3. **Saved app rule** for this screen: `hide` or `show`.
   4. **Session workspace toggle** for this screen.
   5. **Saved workspace rule** for this screen.
   6. **This screen's default**: its entry in `monitor-default-states`, else `default-workspace-state`.

The focused screen follows the focused window. Every other screen follows the most recently used window on it in the current workspace.

When `org.gnome.mutter workspaces-only-on-primary` is on, the other screens do not switch workspaces, so each has a single workspace rule called `All workspaces`.

With isolation off, one decision is made from the focused window: bypass, session override, saved app rule, session workspace toggle, saved workspace rule, then the last state if nothing is focused but windows are open, then `default-workspace-state`.

The extension watches both app-rule files but not `dock-workspace-states/`. A hand-edited `.state` file takes effect on the next focus change, workspace switch or toggle.

## Keyboard Shortcuts & OSD

Both keybindings are registered with `Meta.KeyBindingFlags.IGNORE_AUTOREPEAT` in `Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW`:

- **`_toggleApp()` (`toggle-dock`, default `<Shift><Super>d`)**:
  - Calls `_toggleWorkspace()` if no valid app window is focused.
  - Returns immediately if the focused app rule is `'bypass'`.
  - Flips the focused screen's dock (all docks with isolation off).
  - Remembers the new value for the session when `remember-session-state` is `true`, and also saves it when `persist-app-shortcut-state` is `true` (per app only).
  - Shows an OSD pill (`<App Name>: Dock Shown` / `Hidden`) when `notify-on-app-toggle` is `true`.
- **`_toggleWorkspace()` (`toggle-workspace-dock`, default `<Shift><Super>w`)**:
  - Flips the focused screen's workspace baseline (session toggle, else saved rule, else the screen's default), and saves it when `persist-workspace-shortcut-state` is `true`.
  - Deletes any conflicting session override for the active window and app.
  - Updates the dock at once only if the active app has no `'show'`/`'hide'` rule and is not `'bypass'`.
  - Shows an OSD pill when `notify-on-workspace-toggle` is `true`, appending `(App: Always Shown)`, `(App: Always Hidden)`, or `(App: Bypass)` when applicable.

The message appears on the screen that was toggled. With `auto-elevate-dock` on it is lifted clear of a bottom dock, and `notification-vertical-offset` is added. The lift is a `translation_y` on that screen's OSD actor, reset when it hides and on `disable()`. Volume and brightness indicators are never moved.

## Workspace Syncing & Adding

`_syncWorkspaces()` inspects all workspaces for non-sticky, non-`skip_taskbar` windows and sets `workspace-list` to at least `max(4, maxUsedIndex + 2, n)` names from `workspace-names` (defaulting unnamed slots to `Workspace N`).

When adding a workspace in `prefs.js`:

1. Appends the name to `org.gnome.desktop.wm.preferences` `workspace-names`.
2. Saves a rule for it if `Show dock` or `Hide dock` is chosen.
3. Increments `org.gnome.desktop.wm.preferences` `num-workspaces` if `org.gnome.mutter` `dynamic-workspaces` is `false`.
4. Increments `request-add-workspace`, which triggers `global.workspace_manager.append_new_workspace(false, global.get_current_time())` in `extension.js`.

File names replace `/` and `\0` in a workspace name with `-` and trim whitespace.

Deleting an extra workspace (`i >= 4`) in `prefs.js` removes its entry from `workspace-names` and deletes its `.state` files, without decrementing `num-workspaces`.

## Settings Window

After editing rule files, `prefs.js` increments `rules-revision`, so the extension reloads them and applies at once. The window follows screens being plugged in or out (`MonitorsChanged`).

**Screens not connected** lists saved rules whose screen is absent. The extension records when each screen was last connected in `dock-monitor-seen.json`; a screen with no record is counted from when it was first noticed. Removing writes a copy to `dock-monitor-removed/<time>.json` first. Undo restores it without overwriting anything saved since; Redo skips screens that are connected again. A removed screen is not re-created from old rule files at the next start.

## Usage Log and Suggestions

Design: [experiment 06, section 5](05-experiments/experiment-06-two-screen-dock-and-usage-suggestions.md). What was built and why: [experiment 10](05-experiments/experiment-10-usage-suggestions.md).

### The log

Written only while `usage-logging` is on. One file per local day, `~/.local/state/adaptive-dock/usage/YYYY-MM-DD.jsonl` (folder `0700`, files `0600`), one JSON object per line:

```json
{"t":1798690000,"e":"focus","ids":["org.gnome.Totem","totem"],"screen":"eDP-1","shown":false,"rule":"hide"}
{"t":1798690060,"e":"toggle","ids":["org.gnome.Totem","totem"],"screen":"eDP-1","shown":true,"rule":"hide"}
{"t":1798690120,"e":"end"}
```

| Field | Meaning |
| --- | --- |
| `t` | Unix time in seconds |
| `e` | `focus` (the focused app, screen or state changed), `toggle` (the app shortcut), `end` (no app focused, or the extension was disabled, which includes the lock screen) |
| `ids` | The window's app ids, best first, at most 5. Paths, `window:N` stand-ins and text over 128 characters are left out |
| `screen` | The screen's rule name, or `*` with isolation off |
| `shown` | Whether that screen's dock is shown (after the press, for `toggle`) |
| `rule` | The app rule then in force, if any. A press that also saved the rule is logged under the saved rule |

Events are buffered for up to 10 seconds (64 lines at most). Limits: 512 KiB a day (focus events stop at 384 KiB, so presses still fit), 4 MiB in all (oldest days go first), 14 days kept. Old days are removed when the extension is enabled and on the first write of a day. A broken line is skipped on reading; after half a line, the next write starts a new one. Symbolic links are neither followed nor written to. A write that fails loses those events and logs one warning.

### The engine

`suggest()` groups events by screen and app (by app alone with isolation off) and offers a rule when:

- presses made **while the current rule was in force**, and after the last Accept for that app and screen, number at least 5 (`minToggles`). Presses less than 15 s apart (`burstSeconds`) are merged: they count once, or not at all if the dock ends as it began,
- on at least 3 different days (`minDays`),
- at least 70% the same way (`share`),
- and the current rule does not already do that. `bypass` apps are never suggested.

Time with the dock hidden is reported but not used, because it mostly repeats the rules already in force. One stretch of focus counts for at most 30 minutes.

Rules listed in `dock-suggestion-wishes.json` are offered on each connected screen until set, accepted once, or dismissed. A habit for the same app and screen takes their place.

### Decisions, undo and redo

`~/.local/state/adaptive-dock/suggestions.json` holds `dismissed`, `snoozed` (until when) and `handled` (when a suggestion was last accepted). Every Accept, Not now, Dismiss and "Allow again" is one step: one Undo reverts it, Redo repeats it. Undo and Redo never replace a rule changed somewhere else since, and a Not now whose 7 days are over cannot be undone or redone; the page says so.

After writing a rule the settings window increments `rules-revision`; after **Clear history** it increments `usage-cleared`, and the extension drops what it had not written yet.

## Configuration Files

All live under `GLib.get_user_config_dir()` (typically `~/.config`):

| File | Holds |
| --- | --- |
| `dock-monitor-app-states.json` | App rules per screen: `{"version": 1, "monitors": {"eDP-1": {"firefox": "hide"}}}` |
| `dock-workspace-states/<screen>/<name>.state` | One screen's workspace rule: `show`, `hide`, `true`, `false`, or `default` (no rule, and do not fall back) |
| `dock-app-states.json` | App rules with isolation off: `{"firefox": "hide"}`, values `show`, `hide`, `bypass` |
| `dock-workspace-states/<name>.state` | Workspace rules with isolation off; the main screen also reads one when it has no rule of its own |
| `dock-monitor-seen.json` | When each screen was last connected |
| `dock-monitor-removed/<time>.json` | Copies of removed screen rules |
| `dock-suggestion-wishes.json` | Optional, written by hand: `{"apps": {"<app id>": "hide"}}` |

The usage log and the suggestion decisions are under `~/.local/state/adaptive-dock/` (see above).

On the first start with isolation on, the old single-screen rules are copied to the main screen's entry. The old files are kept. When the settings window or the removal code finds a per-screen rule file that cannot be parsed, it renames it to `.corrupt` before writing a new one.

## Extension GSettings Keys (`org.gnome.shell.extensions.adaptive-dock`)

| Key | Type | Default | Purpose |
| --- | --- | --- | --- |
| `toggle-dock` | `as` | `['<Shift><Super>d']` | App/window toggle shortcut |
| `toggle-workspace-dock` | `as` | `['<Shift><Super>w']` | Workspace baseline toggle shortcut |
| `remember-session-state` | `b` | `true` | Remember manual shortcut toggles in memory |
| `remember-per-window` | `b` | `false` | Default isolation scope (`true` = per window, `false` = per app) |
| `per-window-apps` | `as` | `[]` | App IDs forced to per-window isolation |
| `per-app-apps` | `as` | `[]` | App IDs forced to per-app isolation |
| `request-add-workspace` | `i` | `0` | Counter incremented by `prefs.js` to append a workspace |
| `workspace-list` | `as` | `[]` | Synced list of workspace names |
| `edge-hover-reveal` | `b` | `false` | No longer used to set the dock |
| `notify-on-app-toggle` | `b` | `true` | Enable OSD for app/window toggles |
| `notify-on-workspace-toggle` | `b` | `true` | Enable OSD for workspace toggles |
| `auto-elevate-dock` | `b` | `true` | Lift on-screen messages clear of a bottom dock |
| `notification-vertical-offset` | `i` | `0` | Upward OSD shift in pixels (`0`–`400` in prefs) |
| `osd-app-icon-style` | `s` | `'eye'` | `'eye'` (`view-reveal/conceal-symbolic`) or `'window'` (`focus-windows/window-minimize-symbolic`) |
| `osd-workspace-icon-style` | `s` | `'display'` | `'display'`, `'grid'`, `'multitasking'`, or `'wallpaper'` |
| `monitor-default-states` | `s` | `'{}'` | JSON map of screen name to `show` or `hide` |
| `rules-revision` | `i` | `0` | Counter the settings window increments after editing rule files |
| `usage-logging` | `b` | `false` | Record app usage for suggestions |
| `usage-cleared` | `i` | `0` | Counter the settings window increments after clearing the usage log |
| `default-workspace-state` | `s` | `'show'` | Default when no rule applies |
| `persist-app-shortcut-state` | `b` | `false` | Save app shortcut toggles to disk |
| `persist-workspace-shortcut-state` | `b` | `false` | Save workspace shortcut toggles to disk |
| `integrate-space-bar` | `b` | `true` | Add the dock toggle to the Space Bar menu |
| `per-monitor-isolation` | `b` | `true` | Decide each screen separately |

## Cleanup on Disable & Uninstall

`disable()` ends and writes the usage log, records the connected screens, removes the dock hooks and keybindings, disconnects signals, cancels file monitors and timers, clears all in-memory session maps, and resets OSD `translation_y` to `0`. It does **not** restore Dash to Dock / Ubuntu Dock GSettings keys.

`uninstall.sh` disables `adaptive-dock@harsh.patel` and removes `$HOME/.local/share/gnome-shell/extensions/adaptive-dock@harsh.patel`, leaving the rule files above and the GSettings values intact.

## Scripts & Legacy Files

- **`scripts/dock-toggle-shortcut.sh`** — X11 only (`xprop`). Hardcodes `~/.local/share/gnome-shell/extensions/dash-to-dock@micxgx.gmail.com/schemas`, toggles `intellihide`, and writes `~/.config/dock-workspace-states/<workspace>.state`.
- **`scripts/workspace-dock-toggle.sh`** — X11 only (`xprop -spy`). Watches `_NET_CURRENT_DESKTOP`, `_NET_DESKTOP_NAMES`, and `_NET_NUMBER_OF_DESKTOPS`, renames `.state` files on workspace rename, defaults new workspaces to `true`, and writes `intellihide`.
- **`scripts/toggle_dock.sh`** — Checks `gnome-extensions info ubuntu-dock@ubuntu.com` and enables or disables it.
- **`legacy/dock-autohide-extension/`** — Earlier GNOME Shell `46`-only prototype (`dock-autohide@harsh.patel`) with app > workspace focus tracking and no prefs, shortcuts, bypass, or session memory.
- **`legacy/dock-manager-gtk3/dock-gui.py`** — GTK3 editor for `~/.config/dock-app-states.json` (`none`, `hide`, `show`).
- **`legacy/app-dock-wrapper.sh`** — Sets Dash to Dock `intellihide` before `exec "$@"`.
- **`legacy/dock-gui-yad.sh`** — YAD dialog that injects `~/app-dock-wrapper.sh` into `~/.local/share/applications/*.desktop` files.
