# Experiment 07: Hide and show the dock per screen (fix run)

- **Date**: 2026-12-19, 00:30 to 01:10 IST
- **Branch**: `fix/per-screen-dock`, commit `3170c99` (code + sandbox), on top of `a970967` (exp 06 docs). Pushed to origin afterwards (tip `94a5a6f`); not merged into `main` as of 2026-12-31 ([merge review](../merge-review-per-screen-dock.md)).
- **Revert point**: tag `pre-per-screen-dock` at `670d7fd`
- **Setup**: GNOME Shell 46.0, Wayland, `ubuntu:GNOME`. Laptop `eDP-1` (AUO 0x6db2), UScreen tablet `DVI-I-1` (USC / UScreen / 0x00000001). Dash to Dock from `~/.local` (version 9999), `multi-monitor=true`.
- **Your picks**: both screens switch workspace together; tablet default is show.
- **Result**: sandbox 30 of 30 checks pass (run twice after the last code change). No Adaptive Dock errors in the sandbox shell log. Installed; loads at your next logout and login. No shell restart.

## What changed

| Area | Before | After |
|---|---|---|
| Who sets the dock | One write to Dash to Dock's global `intellihide` key, so both docks flipped together | `perscreen.js` sets intellihide on each Dash to Dock dock by itself. Global key is not touched while the bridge works |
| Which screens are decided | Only the focused one | Every screen, every time. The focused screen uses the focused window; the other uses its own top window |
| When it re-checks | Focus change, workspace change | Also when a window moves between screens and on restack (120 ms debounce) |
| Tablet's default | Global `default-workspace-state` | New key `monitor-default-states` (JSON per screen); tablet left at show, so no entry is written |
| Tablet workspace rules | Tablet could read the laptop's old (pre-isolation) workspace rule | Old global rules only apply to the laptop |
| Workspaces | Only the laptop switched (`workspaces-only-on-primary` true from the Ubuntu override) | Both switch (`workspaces-only-on-primary` false, set as your user value) |
| Screen names | Rules saved under `DVI-I-2` on 5 Nov, `DVI-I-1` today, so tablet rules got lost | Saved under `USC-UScreen`, the same name in the extension and the settings window. Old entries copied over once, never moved or deleted |

## Bugs fixed

- **B1** Only the focused screen was evaluated; the other got the same state.
- **B2** Moving a window to the other screen without a focus change did not re-check.
- **B3** The tablet inherited the laptop's legacy workspace rule (global `dock-workspace-states/*.state` files).
- **B4** UScreen's connector name changes between sessions, so tablet rules were lost.
- **B5** A slow DisplayConfig call at login wrote rules under a fake screen called `primary`. Now nothing is written until the screen names are known, with a retry every 1.5 s (up to 10 tries).
- **B6** Window counts skipped windows shown on all workspaces, which is every tablet window in laptop-only mode.
- **B7** The settings window listed screens by connector (`DVI-I-1`), so a tablet rule set there would land under a different name from the one the extension now reads. Both now use `monitorkey.js`.
- **B8** (found in sandbox run 1) With two identical screens, the first one's name changed when the second was unplugged. Now the lowest serial keeps the plain name.
- Session toggles (Super shortcut flips) were wiped on every UScreen disconnect; now they survive.

## Design choices (each one can be undone)

- **D1** The bridge wraps `_updateVisibilityMode` on each dock object, not on Dash to Dock's class, and only when the dock is usable. Undo: turn off per-monitor isolation in settings (removes every wrap; code path only, not sandbox-tested), disable the extension (removes every wrap, T10), or revert the commit.
- **D2** Screen names: built-in panels (eDP, LVDS, DSI) keep the connector name; other screens use vendor-product, plus serial only for duplicates. Undo: revert `monitorkey.js`; old connector entries were kept.
- **D3** When only the laptop switches workspaces, the tablet has one rule named `All workspaces`. Undo: revert `_wsIndexForMonitor`.
- **D4** Unplugging the tablet no longer clears its session toggles.
- **D5** The screen without focus follows its most recently used window on the current workspace.
- **D6** Tablet default show equals the global default, so `monitor-default-states` stays `{}`. To make the tablet default hide later: `gsettings --schemadir ~/.local/share/gnome-shell/extensions/adaptive-dock@harsh.patel/schemas set org.gnome.shell.extensions.adaptive-dock monitor-default-states '{"USC-UScreen":"hide"}'`
- **D7** The per-screen default has no settings-window control yet (backend first).
- **D8** If Dash to Dock can't be reached (disabled, reloading), Adaptive Dock falls back to the old global key for the focused screen only.

## Sandbox

`tests/sandbox/run.sh` starts a headless GNOME Shell with two virtual screens (1920x1080 and 1280x800), its own D-Bus, dconf and config folders under `/tmp/adsandbox`, your Dash to Dock and Adaptive Dock settings loaded from the backup, and a test driver extension that opens real Wayland windows (`tests/sandbox/win.js`). It checks afterwards that your real dconf and rule files did not change (both "yes" on every run).

| Check | What it proves | Result |
|---|---|---|
| T0 | Two docks, bridge connected, names resolved, no `primary` folder | 4/4 |
| T1 | Movie hidden on laptop, Chrome shown on tablet, global key untouched | 3/3 |
| T2 | App shortcut on the tablet flips only the tablet | 2/2 |
| T3 | Empty tablet uses its default; moving a window re-checks | 2/2 |
| T4 | Laptop workspace rule does not reach the tablet | 1/1 |
| T5 | Per-screen default hide, then back to show | 2/2 |
| T6 | Tablet's own rule on workspace 2 when both switch | 3/3 |
| T7 | Laptop-only mode uses the tablet's `All workspaces` rule | 3/3 |
| T8 | Tablet drop and reconnect, in both modes: one dock, laptop rule works, tablet keeps its name and rules | 6/6 |
| T9 | Five quick drop and reconnect cycles: two docks, bridge OK | 1/1 |
| T10 | Disabling Adaptive Dock removes its hooks; re-enable reconnects | 3/3 |
| **Total** | | **30/30** |

Run 1 had 2 failures in T7 (a test bug: a session toggle left by T2 rightly beat the workspace rule) and lost results after T10 (GNOME re-enables later extensions when one is toggled; the driver now starts once). It also showed B8.

Things seen in the sandbox that are GNOME's, not ours:
- When the tablet drops, its windows move to the laptop's current workspace. In laptop-only mode they also stop being on all workspaces.
- Switching `workspaces-only-on-primary` moves the tablet's windows onto the current workspace; they don't go back to where they were.
- 6 `monitor is undefined` errors from GNOME Shell's workspace view and Dash to Dock while a screen is removed. None from Adaptive Dock.

Not tested: the legacy path with per-monitor isolation off (your setting is on), the settings window itself (no display in the headless shell; code checked only), and real UScreen hardware (next login).

## What was done on your laptop

1. Backup: `~/.local/share/adaptive-dock-backups/2026-12-19-pre-per-screen/` (installed extension, both rule files, workspace rule folder, Adaptive Dock and Dash to Dock settings, the mutter value).
2. Installed the branch to `~/.local/share/gnome-shell/extensions/adaptive-dock@harsh.patel` and compiled its schema.
3. `gsettings set org.gnome.mutter workspaces-only-on-primary false` (with `XDG_CURRENT_DESKTOP=ubuntu:GNOME`). Before: true from the Ubuntu override, no user value.

## How to undo

- Workspaces: `XDG_CURRENT_DESKTOP=ubuntu:GNOME gsettings reset org.gnome.mutter workspaces-only-on-primary`
- Code: `git checkout pre-per-screen-dock`, or copy `adaptive-dock@harsh.patel` from the backup folder back over the installed one, then log out and in.
- Rules: copy `dock-monitor-app-states.json`, `dock-app-states.json` and `dock-workspace-states/` from the backup folder to `~/.config/`.
- Settings: `dconf load /org/gnome/shell/extensions/adaptive-dock/ < adaptive-dock.dconf` from the backup folder.

## Done / to do / bugs

**Done**: B1 to B8, per-screen default backend, both-switch mode, sandbox suite, install, docs.

**To do**
- Check on the real tablet after the next login (journal lines start with `Adaptive Dock:`; look for "per-screen dock bridge connected").
- ~~Settings window: per-screen default control, and an `All workspaces` row for the tablet in laptop-only mode.~~ Done in [experiment 09](experiment-09-per-screen-settings.md), which also tests the path with isolation off and the settings window.
- Usage-based hide/show suggestions (design in exp 06).
- Native GNOME patching stays on the backlog (outside this repo).

**Known limits**
- Two identical external screens: if the first is unplugged, the second takes the plain name.
- The screen without focus is decided by its most recently used window, which may not be the one you look at.
