# How Adaptive Dock Works

This document explains the runtime logic, configuration files, GSettings keys, and edge cases in `extension/adaptive-dock@harsh.patel/` (version `2` in `metadata.json`).

## Architecture

Adaptive Dock consists of three parts:

1. **`extension.js`** — Runs inside GNOME Shell. Listens to window focus, workspace changes, workspace renames/reorders, tracked window updates, extension GSettings changes, and changes to `~/.config/dock-app-states.json`. Writes dock visibility directly to Dash to Dock or Ubuntu Dock GSettings.
2. **`prefs.js`** — Libadwaita / GTK4 preferences window (`General`, `Apps`, and `Workspaces` pages). Edits Adaptive Dock GSettings, Dash to Dock / Ubuntu Dock GSettings (edge reveal, delays, animation, fullscreen/urgent flags), `~/.config/dock-app-states.json`, `~/.config/dock-workspace-states/*.state`, and `org.gnome.desktop.wm.preferences` `workspace-names`.
3. **`schemas/org.gnome.shell.extensions.adaptive-dock.gschema.xml`** — Defines all 14 extension GSettings keys.

## Dock Schema Discovery & Control

`_getDockSettings()` (in both `extension.js` and `prefs.js`) looks for schemas in this order:

1. Default `Gio.SettingsSchemaSource` for `org.gnome.shell.extensions.dash-to-dock`, then `org.gnome.shell.extensions.ubuntu-dock`.
2. Custom schema directories under:
   - `$XDG_DATA_HOME/gnome-shell/extensions/dash-to-dock@micxgx.gmail.com/schemas`
   - `$XDG_DATA_HOME/gnome-shell/extensions/ubuntu-dock@ubuntu.com/schemas`
   - `/usr/share/gnome-shell/extensions/dash-to-dock@micxgx.gmail.com/schemas`
   - `/usr/share/gnome-shell/extensions/ubuntu-dock@ubuntu.com/schemas`

If neither schema is found, `enable()` logs `Adaptive Dock: Dash to Dock / Ubuntu Dock not found` and returns early.

Every call to `_setDockVisibility(show)` enforces:

| Dock GSettings key | Value written | Purpose |
| --- | --- | --- |
| `dock-fixed` | `false` | Keeps intelligent autohide enabled so the dock can hide |
| `autohide` | `true` | Keeps autohide enabled at all times |
| `require-pressure-to-show` | `!edge-hover-reveal` | Ties edge hover reveal to disabling pressure requirement |
| `intellihide` | `show` (`true` = show, `false` = hide) | Uses Dodge windows on to show the dock, and off (with `autohide=true`) to hide it |

Each key is only written if it exists on the schema (`_hasKey`) and its current value differs. `prefs.js` also sets `autohide = true` when opening General preferences if `dockSettings` is found, and binds these additional dock keys directly when present: `pressure-threshold` (`0`–`100`, step `5`), `show-delay` (`0`–`2.0` s, step `0.05`), `hide-delay` (`0`–`2.0` s, step `0.05`), `animation-time` (`0.05`–`2.0` s, step `0.05`), `autohide-in-fullscreen`, and `show-dock-urgent-notify`.

Because Adaptive Dock edits global dock GSettings keys, there is no per-screen or per-monitor dock visibility logic in this checkout.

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

`_resolveAppState(ids)` looks up rules in `~/.config/dock-app-states.json`:

1. Exact key match for each identifier in order.
2. Fallback case-insensitive substring match (`lowerId.includes(lowerKey) || lowerKey.includes(lowerId)`).
3. Otherwise returns `'none'`.

## Visibility Precedence (`_apply`)

1. **Focus-loss deferral**: If no valid app window is focused and `force` is `false`, `_apply()` schedules a 300 ms `GLib.timeout_add` callback calling `_apply(true)`. This lets launchers, popup utilities, and focus transitions settle before falling back to workspace rules.
2. **De-duplication**: Skips work if `!force` and `${wsIndex}:${winId ?? appId}` matches `_lastKey`.
3. **Bypass rule**: If `win` matches `appRule === 'bypass'`, `_apply()` keeps the existing state and re-applies `_lastNonBypassedShowState` (when non-null), then returns.
4. **Session override** (only when `remember-session-state` is `true`, `win` and `appId` exist):
   - `_isPerWindow(appId)` checks `per-window-apps` first, then `per-app-apps`, then falls back to `remember-per-window`.
   - Per-window mode checks `_sessionWindowStates` keyed by `win.get_id()`. Entries are deleted when the window emits `unmanaged`.
   - Per-app mode checks `_sessionAppStates` for any matching identifier in `ids`.
5. **Persistent app rule**: `'hide'` -> `false`; `'show'` -> `true`.
6. **Session workspace override**: `_sessionWorkspaceStates` keyed by `wsIndex`.
7. **Persistent workspace rule**: Reads `<configDir>/dock-workspace-states/<workspaceName>.state`, where `<workspaceName>` comes from `org.gnome.desktop.wm.preferences` `workspace-names[wsIndex]` or `Workspace <wsIndex + 1>`. `'false'`/`'hide'` -> `false`; `'true'`/`'show'` -> `true`.
8. **Empty-focus preservation**: If no window is focused, the active workspace has non-sticky non-`skip_taskbar` windows, and `_lastNonBypassedShowState !== null`, keep `_lastNonBypassedShowState`.
9. **Default fallback**: `show = true`.

Note: `extension.js` installs a `Gio.FileMonitor` on `dock-app-states.json` (triggering reload and `_apply(true)`), but does **not** monitor `dock-workspace-states/`. Changes to `.state` files take effect on the next evaluation (focus change, workspace switch, or toggle).

## Keyboard Shortcuts & OSD

Both keybindings are registered with `Meta.KeyBindingFlags.IGNORE_AUTOREPEAT` in `Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW`:

- **`_toggleApp()` (`toggle-dock`, default `<Shift><Super>d`)**:
  - Calls `_toggleWorkspace()` if no valid app window is focused.
  - Returns immediately if the focused app rule is `'bypass'`.
  - Flips the current `intellihide` boolean (does not write to disk) and updates `_lastNonBypassedShowState`.
  - Saves the new value into `_sessionWindowStates` or `_sessionAppStates` when `remember-session-state` is `true`.
  - Shows an OSD pill (`<App Name>: Dock Shown` / `Hidden`) when `notify-on-app-toggle` is `true`.
- **`_toggleWorkspace()` (`toggle-workspace-dock`, default `<Shift><Super>w`)**:
  - Computes current workspace baseline from `_sessionWorkspaceStates`, else disk `.state`, else `true`, then stores the inverted value in `_sessionWorkspaceStates` for `wsIndex`.
  - Deletes any conflicting session override for the active `winId` and `ids`.
  - Immediately updates dock visibility only if the active app has no explicit persistent `'show'`/`'hide'` rule and is not `'bypass'`.
  - Shows an OSD pill when `notify-on-workspace-toggle` is `true`, appending `(App: Always Shown)`, `(App: Always Hidden)`, or `(App: Bypass)` when applicable.

OSD vertical offset is applied by setting `translation_y = -offset` on each `Main.osdWindowManager._osdWindows` item's `_hbox` (or the OSD actor itself). `disable()` resets `translation_y = 0`.

## Workspace Syncing & Adding

`_syncWorkspaces()` inspects all workspaces for non-sticky, non-`skip_taskbar` windows and sets `workspace-list` to at least `max(4, maxUsedIndex + 2, n)` names from `workspace-names` (defaulting unnamed slots to `Workspace N`).

When adding a workspace in `prefs.js`:

1. Appends the name to `org.gnome.desktop.wm.preferences` `workspace-names`.
2. Writes `<configDir>/dock-workspace-states/<sanitizedName>.state` if `Show dock` (`'show'`) or `Hide dock` (`'hide'`) is chosen.
3. Increments `org.gnome.desktop.wm.preferences` `num-workspaces` if `org.gnome.mutter` `dynamic-workspaces` is `false`.
4. Increments `request-add-workspace`, which triggers `global.workspace_manager.append_new_workspace(false, global.get_current_time())` in `extension.js`.

`prefs.js` sanitizes workspace names by replacing `/` and `\0` with `-` and trimming whitespace. `extension.js` reads `<name>.state` directly without sanitizing, so workspace names containing `/` will not match between the two.

Deleting an extra workspace (`i >= 4`) in `prefs.js` removes its entry from `workspace-names` and deletes its `.state` file, without decrementing `num-workspaces`.

## Configuration Files

Both files live under `GLib.get_user_config_dir()` (typically `~/.config`):

- **`dock-app-states.json`** — JSON object mapping desktop base IDs to `"show"`, `"hide"`, or `"bypass"` (e.g. `{"firefox": "hide"}`). Absent keys behave as `Default`. (`prefs.js` also recognizes legacy `"true"` / `"false"` values when populating dropdowns; `extension.js` checks strictly `'show'`, `'hide'`, and `'bypass'`.)
- **`dock-workspace-states/<name>.state`** — Plain text file containing `show`, `hide`, `true`, or `false`. Missing file behaves as `Default`.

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
| `edge-hover-reveal` | `b` | `false` | Sets dock `require-pressure-to-show` to its inverse |
| `notify-on-app-toggle` | `b` | `true` | Enable OSD for app/window toggles |
| `notify-on-workspace-toggle` | `b` | `true` | Enable OSD for workspace toggles |
| `notification-vertical-offset` | `i` | `0` | Upward OSD shift in pixels (`0`–`400` in prefs) |
| `osd-app-icon-style` | `s` | `'eye'` | `'eye'` (`view-reveal/conceal-symbolic`) or `'window'` (`focus-windows/window-minimize-symbolic`) |
| `osd-workspace-icon-style` | `s` | `'display'` | `'display'`, `'grid'`, `'multitasking'`, or `'wallpaper'` |

## Cleanup on Disable & Uninstall

`disable()` removes keybindings, disconnects signals, cancels the file monitor and defer timer, clears all in-memory session maps, and resets OSD `translation_y` to `0`. It does **not** restore Dash to Dock / Ubuntu Dock GSettings keys.

`uninstall.sh` disables `adaptive-dock@harsh.patel` and removes `$HOME/.local/share/gnome-shell/extensions/adaptive-dock@harsh.patel`, leaving `~/.config/dock-app-states.json`, `~/.config/dock-workspace-states/`, and GSettings values intact.

## Scripts & Legacy Files

- **`scripts/dock-toggle-shortcut.sh`** — X11 only (`xprop`). Hardcodes `~/.local/share/gnome-shell/extensions/dash-to-dock@micxgx.gmail.com/schemas`, toggles `intellihide`, and writes `~/.config/dock-workspace-states/<workspace>.state`.
- **`scripts/workspace-dock-toggle.sh`** — X11 only (`xprop -spy`). Watches `_NET_CURRENT_DESKTOP`, `_NET_DESKTOP_NAMES`, and `_NET_NUMBER_OF_DESKTOPS`, renames `.state` files on workspace rename, defaults new workspaces to `true`, and writes `intellihide`.
- **`scripts/toggle_dock.sh`** — Checks `gnome-extensions info ubuntu-dock@ubuntu.com` and enables or disables it.
- **`legacy/dock-autohide-extension/`** — Earlier GNOME Shell `46`-only prototype (`dock-autohide@harsh.patel`) with app > workspace focus tracking and no prefs, shortcuts, bypass, or session memory.
- **`legacy/dock-manager-gtk3/dock-gui.py`** — GTK3 editor for `~/.config/dock-app-states.json` (`none`, `hide`, `show`).
- **`legacy/app-dock-wrapper.sh`** — Sets Dash to Dock `intellihide` before `exec "$@"`.
- **`legacy/dock-gui-yad.sh`** — YAD dialog that injects `~/app-dock-wrapper.sh` into `~/.local/share/applications/*.desktop` files.
