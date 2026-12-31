# Adaptive Dock

Adaptive Dock is a GNOME Shell extension (version 2) that automatically shows or hides your dock based on the focused application, active workspace, and session-only keyboard toggles. It controls an existing [Dash to Dock](https://github.com/micheleg/dash-to-dock) or Ubuntu Dock installation through its GSettings keys (`dock-fixed`, `autohide`, `require-pressure-to-show`, and `intellihide`). Status: usable extension; no automated test suite and no per-screen behaviour yet.

## What you need

- **GNOME Shell**: `46`, `47`, `48`, `49`, or `50` (declared in [metadata.json](extension/adaptive-dock@harsh.patel/metadata.json); see [What is tested and not](#what-is-tested-and-not)).
- **Dock extension**: [Dash to Dock](https://github.com/micheleg/dash-to-dock) or Ubuntu Dock installed and enabled (enable only one; preferences warns if both are enabled).
- **Display server**: Wayland or X11 for the extension. The optional `scripts/dock-toggle-shortcut.sh` and `scripts/workspace-dock-toggle.sh` helpers require X11 and `xprop`.
- **Installer tools**: `glib-compile-schemas` (run by `install.sh`). For downloading a release (`install.sh --release` / `--latest` or piped from GitHub), `curl` or `wget` and `unzip` or `python3`.
- **Packaging**: `make` and `zip` for `make zip`.
- **Legacy only**: GTK3 / PyGObject for `legacy/dock-manager-gtk3/dock-gui.py`, or `yad` for `legacy/dock-gui-yad.sh`.

## Install

From GitHub without cloning (downloads the latest release):

```bash
curl -sSL https://raw.githubusercontent.com/harshp2008/Adaptive-Dock/main/install.sh | bash
```

From a local clone (installs from `extension/adaptive-dock@harsh.patel/`):

```bash
git clone https://github.com/harshp2008/Adaptive-Dock.git
cd Adaptive-Dock
./install.sh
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
- `gnome-extensions prefs adaptive-dock@harsh.patel` — Open preferences (`General`, `Apps`, and `Workspaces` pages).
- `Shift+Super+D` (`toggle-dock`) — Toggle dock visibility for the focused app or window in session memory (toggles workspace baseline if no app window is focused; ignored on `Bypass` apps).
- `Shift+Super+W` (`toggle-workspace-dock`) — Toggle the active workspace baseline in session memory and clear the active app/window session override.
- `./install.sh` (or `make install`) — Install from local source, create `~/.config/dock-workspace-states`, and compile GSettings schemas.
- `./install.sh --release` (or `./install.sh --latest`) — Download and extract the latest GitHub release zip instead of using local source.
- `make zip` — Package `extension/adaptive-dock@harsh.patel` into `adaptive-dock@harsh.patel.shell-extension.zip`.
- `./uninstall.sh` — Disable the extension and delete its installed directory while keeping saved config files.
- `./scripts/dock-toggle-shortcut.sh` — X11 helper using `xprop` to toggle Dash to Dock `intellihide` and write `~/.config/dock-workspace-states/<workspace>.state`.
- `./scripts/workspace-dock-toggle.sh` — X11 watcher using `xprop -spy` to apply per-workspace `.state` files to Dash to Dock `intellihide` and rename files when workspaces are renamed.
- `./scripts/toggle_dock.sh` — Enable or disable `ubuntu-dock@ubuntu.com` via `gnome-extensions`.

Older prototypes live in `legacy/` (`dock-autohide-extension/`, `dock-manager-gtk3/dock-gui.py`, `app-dock-wrapper.sh`, `dock-gui-yad.sh`) and are not installed by `install.sh`.

## Undo / uninstall

```bash
./uninstall.sh
```

What you should see: `Adaptive Dock removed. Configuration in ~/.config/dock-app-states.json and ~/.config/dock-workspace-states/ was left in place.`

To also remove saved app and workspace rules:

```bash
rm -rf ~/.config/dock-app-states.json ~/.config/dock-workspace-states
```

Disabling or uninstalling does **not** restore Dash to Dock / Ubuntu Dock keys (`dock-fixed`, `autohide`, `require-pressure-to-show`, `intellihide`) or clear Adaptive Dock's GSettings keys under `org.gnome.shell.extensions.adaptive-dock`. Adjust your dock settings in Dash to Dock / Ubuntu Dock preferences if you want your previous behaviour back.

## If something is wrong

- **Extension does nothing / log shows `Dash to Dock / Ubuntu Dock not found`**: Install and enable Dash to Dock or Ubuntu Dock, reload GNOME Shell, and re-enable Adaptive Dock.
- **Both Dash to Dock and Ubuntu Dock are enabled**: Open preferences; the `General` tab banner provides a **Disable Ubuntu Dock** button.
- **Dock stays auto-hidden after disabling or uninstalling**: Reset `dock-fixed`, `autohide`, `require-pressure-to-show`, and `intellihide` in Dash to Dock / Ubuntu Dock settings.
- **Workspace rule edits do not apply right away**: The extension watches `~/.config/dock-app-states.json` for changes, not `~/.config/dock-workspace-states/`; switch focus or workspace to apply an edited `.state` file.
- **Workspace name containing `/` does not match its rule**: `prefs.js` replaces `/` with `-` when writing `.state` files, whereas `extension.js` reads the raw workspace name. Avoid `/` in workspace names.
- **Wrong app matches a rule**: If no exact ID matches, lookup falls back to case-insensitive substring matching. Use full `.desktop` base IDs in `~/.config/dock-app-states.json`.
- **Shortcut has no effect**: `Shift+Super+D` does nothing on `Bypass` apps. Check bindings under Preferences > General > Keyboard Shortcuts.
- **`scripts/` helpers fail on Wayland**: `dock-toggle-shortcut.sh` and `workspace-dock-toggle.sh` rely on `xprop` (X11 only) and hardcode the Dash to Dock schema directory.
- **Release download fails**: `install.sh --release` needs `curl` or `wget` and `unzip` or `python3`; run `./install.sh` from a clone when offline.

## How it works

On focus, workspace, and app-rule changes, `extension.js` resolves visibility in order: **Bypass** (keep last non-bypassed state) > **session override** (per window or per app) > **persistent app rule** (`~/.config/dock-app-states.json`) > **session workspace override** > **persistent workspace rule** (`~/.config/dock-workspace-states/<name>.state`) > keep last state if the workspace has windows > **show**. It keeps Dash to Dock / Ubuntu Dock `dock-fixed = false` and `autohide = true`, maps `edge-hover-reveal` to `!require-pressure-to-show`, and toggles `intellihide` (`true` = show, `false` = hide). Focus loss is deferred by 300 ms to avoid flicker during popups and window switches.

See [docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md) for full precedence rules, GSettings keys, file formats, and preferences behaviour.

## What is tested and not

Metadata version `2`, read from commit `0cca966`. There are no automated tests or recorded test results yet.

- **Declared, not verified:** GNOME Shell `46` to `50`; Wayland and X11; Dash to Dock and Ubuntu Dock.
- **Not built:** per-screen (multi-monitor) visibility.
- **Not verified:** the helper scripts in `scripts/` and the prototypes in `legacy/`.

## Links

- [How it works](docs/HOW-IT-WORKS.md)
- [Repository](https://github.com/harshp2008/Adaptive-Dock)
- [Dash to Dock](https://github.com/micheleg/dash-to-dock)

## License

Copyright (C) 2026 Harsh Patel.

Adaptive Dock is free software under the GNU General Public License, version 3 or (at your option) any later version (`GPL-3.0-or-later`). The full text is in [LICENSE](LICENSE). It comes with no warranty.
