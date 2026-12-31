# Adaptive Dock

Adaptive Dock is a GNOME Shell extension (version 2) that automatically shows or hides your dock based on the focused application, active workspace, and keyboard toggles. It controls an existing [Dash to Dock](https://github.com/micheleg/dash-to-dock) or Ubuntu Dock installation. Each screen's dock is decided on its own, so hiding the dock for a film on one screen leaves the other alone. If you turn it on, it can also suggest app rules from the way you use the shortcut.

Status: usable. Per-screen behaviour and suggestions have automated tests in headless GNOME Shell 46 with two virtual screens. Both are newer than the latest release (v1.0.2), so install from a local clone to get them.

## What you need

- **GNOME Shell**: `46`, `47`, `48`, `49`, or `50` (declared in [metadata.json](extension/adaptive-dock@harsh.patel/metadata.json); see [What is tested and not](#what-is-tested-and-not)).
- **Dock extension**: [Dash to Dock](https://github.com/micheleg/dash-to-dock) or Ubuntu Dock installed and enabled (enable only one; preferences warns if both are enabled).
- **For a separate dock on each screen**: Dash to Dock set to show the dock on every monitor. If Adaptive Dock cannot reach the individual docks, it falls back to one setting for all screens, decided by the focused screen. Only Dash to Dock is tested.
- **Display server**: Wayland or X11 for the extension. The optional `scripts/dock-toggle-shortcut.sh` and `scripts/workspace-dock-toggle.sh` helpers require X11 and `xprop`.
- **Installer tools**: `glib-compile-schemas` (run by `install.sh`). For downloading a release (`install.sh --release` / `--latest` or piped from GitHub), `curl` or `wget` and `unzip` or `python3`.
- **Packaging**: `make` and `zip` for `make zip`.
- **Legacy only**: GTK3 / PyGObject for `legacy/dock-manager-gtk3/dock-gui.py`, or `yad` for `legacy/dock-gui-yad.sh`.

## Install

From a local clone (installs from `extension/adaptive-dock@harsh.patel/`):

```bash
git clone https://github.com/harshp2008/Adaptive-Dock.git
cd Adaptive-Dock
./install.sh
```

From GitHub without cloning (downloads the latest release, v1.0.2, which has no per-screen behaviour and no suggestions):

```bash
curl -sSL https://raw.githubusercontent.com/harshp2008/Adaptive-Dock/main/install.sh | bash
```

What you should see: `Successfully installed Adaptive Dock to <your-home>/.local/share/gnome-shell/extensions/adaptive-dock@harsh.patel` followed by next steps.

Then reload GNOME Shell (on Wayland, log out and back in; on X11, press `Alt+F2`, type `r`, and press `Enter`) and run:

```bash
gnome-extensions enable adaptive-dock@harsh.patel
gnome-extensions prefs adaptive-dock@harsh.patel
```

## Use

- `gnome-extensions enable adaptive-dock@harsh.patel` — Enable the extension.
- `gnome-extensions disable adaptive-dock@harsh.patel` — Disable the extension, clear session memory, and reset the OSD vertical offset.
- `gnome-extensions prefs adaptive-dock@harsh.patel` — Open preferences (`General`, `Apps`, `Workspaces`, and `Suggestions` pages).
- `Shift+Super+D` (`toggle-dock`) — Toggle the dock for the focused app or window, on the focused screen (toggles the workspace baseline if no app window is focused; ignored on `Bypass` apps).
- `Shift+Super+W` (`toggle-workspace-dock`) — Toggle the focused screen's workspace baseline and clear the active app/window session override.
- `./install.sh` (or `make install`) — Install from local source, create `~/.config/dock-workspace-states`, and compile GSettings schemas.
- `./install.sh --release` (or `./install.sh --latest`) — Download and extract the latest GitHub release zip instead of using local source.
- `make zip` — Package `extension/adaptive-dock@harsh.patel` into `adaptive-dock@harsh.patel.shell-extension.zip`.
- `./uninstall.sh` — Disable the extension and delete its installed directory while keeping saved config files.
- `./scripts/dock-toggle-shortcut.sh` — X11 helper using `xprop` to toggle Dash to Dock `intellihide` and write `~/.config/dock-workspace-states/<workspace>.state`.
- `./scripts/workspace-dock-toggle.sh` — X11 watcher using `xprop -spy` to apply per-workspace `.state` files to Dash to Dock `intellihide` and rename files when workspaces are renamed.
- `./scripts/toggle_dock.sh` — Enable or disable `ubuntu-dock@ubuntu.com` via `gnome-extensions`.

Older prototypes live in `legacy/` (`dock-autohide-extension/`, `dock-manager-gtk3/dock-gui.py`, `app-dock-wrapper.sh`, `dock-gui-yad.sh`) and are not installed by `install.sh`.

## Screens

With **Per-Monitor Isolation** on (`General` page, on by default), rules and shortcuts belong to a screen:

- The shortcuts act on the screen that has the focused window.
- A screen without focus follows its own most recently used window.
- **Configuring Display** on the `Apps` and `Workspaces` pages picks which screen you are editing.
- **Default for each screen** (`Workspaces` page) sets what a screen does when no rule applies: `Default` (the general setting), `Show dock` or `Hide dock`.
- If GNOME switches workspaces on the main screen only, every other screen has a single **All workspaces** rule.
- A screen that is new to Adaptive Dock starts with the general default. It does not copy the main screen's rules.

Rules are saved under the connector name for built-in panels (`eDP-1`) and under vendor and product for other screens, so a screen keeps its rules when its connector name changes.

**Screens not connected** (`General` page) lists rules saved for screens that are not plugged in. Each can be removed on its own, or all those not seen for 30 days with one button. Nothing is removed unless you ask. **Undo** and **Redo** work while the settings window is open, and a copy of everything removed stays in `~/.config/dock-monitor-removed/`.

Turn isolation off to use one set of rules and one dock state for all screens.

## Suggestions

Off until you turn on **Record app usage** on the `Suggestions` page.

- **What is recorded**: which app had focus, on which screen, whether its dock was shown, any app rule in force, each press of `Shift+Super+D`, and the times. No window titles and no workspace names. It stays in `~/.local/state/adaptive-dock/usage/` on this computer, readable only by you, and days older than 14 are removed.
- **When a rule is suggested**: you used the shortcut on that app 5 times or more, on 3 different days or more, at least 70% of them the same way, and the current rule does something else. Presses within 15 seconds of each other count once, or not at all if you ended where you began. Each screen is judged on its own.
- **What you can do**: **Accept** sets the rule, **Not now** asks again in 7 days, **Dismiss** never suggests it again. **Undo** and **Redo** work while the settings window is open. Nothing changes until you accept.
- The page also lists what was recorded per app, and **Clear history** deletes it.

You can list rules you already know you want in `~/.config/dock-suggestion-wishes.json`. They are offered on the same page until you accept or dismiss them:

```json
{"apps": {"org.gnome.Totem": "hide"}}
```

With **Persist App Shortcut Toggles** on, each press already sets the rule, so presses lead to no suggestions.

## Undo / uninstall

```bash
./uninstall.sh
```

What you should see: `Adaptive Dock removed. Configuration in ~/.config/dock-app-states.json and ~/.config/dock-workspace-states/ was left in place.` The per-screen files and the usage history listed below are left in place too.

To also remove all saved rules and recorded usage:

```bash
rm -rf ~/.config/dock-app-states.json ~/.config/dock-workspace-states \
       ~/.config/dock-monitor-app-states.json ~/.config/dock-monitor-seen.json ~/.config/dock-monitor-removed \
       ~/.config/dock-suggestion-wishes.json ~/.local/state/adaptive-dock
```

Disabling or uninstalling does **not** restore Dash to Dock / Ubuntu Dock keys (`dock-fixed`, `intellihide`, and `autohide` or `require-pressure-to-show` if you changed them in Adaptive Dock) or clear Adaptive Dock's GSettings keys under `org.gnome.shell.extensions.adaptive-dock`. Adjust your dock settings in Dash to Dock / Ubuntu Dock preferences if you want your previous behaviour back.

## If something is wrong

- **Extension does nothing / log shows `Dash to Dock / Ubuntu Dock not found`**: Install and enable Dash to Dock or Ubuntu Dock, reload GNOME Shell, and re-enable Adaptive Dock.
- **Both Dash to Dock and Ubuntu Dock are enabled**: Open preferences; the `General` tab banner provides a **Disable Ubuntu Dock** button.
- **The dock hides or shows on every screen at once**: Check that **Per-Monitor Isolation** is on. If it is, Adaptive Dock could not reach the individual docks; look for `global dock setting` in `journalctl --user -b | grep 'Adaptive Dock'`.
- **No suggestions appear**: Check **Record app usage** on the `Suggestions` page. A suggestion needs 5 presses of `Shift+Super+D` on one app, on 3 different days, in the last 14.
- **A screen lost its rules**: Rules are saved per screen, and two identical screens are told apart by serial number. Check **Screens not connected** on the `General` page.
- **Dock stays auto-hidden after disabling or uninstalling**: Reset `dock-fixed` and `intellihide` in Dash to Dock / Ubuntu Dock settings.
- **Hand-edited workspace rules do not apply right away**: The extension watches the two app-rule files, not `~/.config/dock-workspace-states/`; switch focus or workspace to apply an edited `.state` file. Changes made in the settings window apply at once.
- **Wrong app matches a rule**: If no exact ID matches, lookup falls back to case-insensitive substring matching. Use full `.desktop` base IDs.
- **Shortcut has no effect**: `Shift+Super+D` does nothing on `Bypass` apps. Check bindings under Preferences > General > Keyboard Shortcuts.
- **`scripts/` helpers fail on Wayland**: `dock-toggle-shortcut.sh` and `workspace-dock-toggle.sh` rely on `xprop` (X11 only) and hardcode the Dash to Dock schema directory.
- **Release download fails**: `install.sh --release` needs `curl` or `wget` and `unzip` or `python3`; run `./install.sh` from a clone when offline.

## How it works

Each screen is decided separately, in this order: **Bypass** (leave that dock as it is) > **session override** for the window or app > **saved app rule** > **session workspace toggle** > **saved workspace rule** > **that screen's default**. The focused screen follows the focused window; other screens follow their own top window. Adaptive Dock sets each dock through Dash to Dock's dock objects, keeps `dock-fixed = false`, and uses `intellihide` to mean shown (`true`) or hidden (`false`). Focus loss is deferred by 300 ms to avoid flicker during popups and window switches.

With **Per-Monitor Isolation** off, one decision drives all docks through the global `intellihide` setting.

Suggestions never act by themselves: an accepted suggestion is an ordinary saved app rule.

See [docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md) for the full order, GSettings keys, file formats and preferences behaviour.

## Tests

```bash
tests/unit/run.sh        # rule files, old-screen records, usage log, suggestions (needs gjs only)
tests/sandbox/run.sh     # the extension in headless GNOME Shell: two screens, upgrading, isolation off, no screen, usage log, opening preferences
tests/sandbox/prefs.sh   # clicks through the settings window with two virtual screens
```

The sandbox tests run a private GNOME Shell with its own settings and config folder, so your session and rules are not touched. They need `gnome-shell`, `dbus-run-session` and a copy of Dash to Dock (`DTD_DIR` overrides where it is read from).

## What is tested and not

- **Tested:** GNOME Shell 46.0 on Wayland with Dash to Dock, in headless sessions with virtual monitors.
- **Tested with made-up logs only:** suggestions. The thresholds have not been tried against weeks of real use.
- **Tried by hand:** a laptop with a tablet as a second screen over USB ([experiment 07](docs/05-experiments/experiment-07-per-screen-dock.md)).
- **Declared, not verified:** GNOME Shell 47 to 50, X11, Ubuntu Dock.
- **Not verified:** the helper scripts in `scripts/` and the prototypes in `legacy/`.

## Links

- [How it works](docs/HOW-IT-WORKS.md)
- [Design notes](docs/00-overview.md) and [experiment records](docs/05-experiments/)
- [Repository](https://github.com/harshp2008/Adaptive-Dock)
- [Dash to Dock](https://github.com/micheleg/dash-to-dock)

## License

Copyright (C) 2026 Harsh Patel.

Adaptive Dock is free software under the GNU General Public License, version 3 or (at your option) any later version (`GPL-3.0-or-later`). The full text is in [LICENSE](LICENSE). It comes with no warranty.
