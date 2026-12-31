# Experiment 06: Two-screen dock behaviour and usage-based suggestions (research only)

- **Date**: 2026-12-18 16:20 IST
- **Branch read**: `feat/dock-geometry-redesign` @ 670d7fd (installed copy is identical, `diff -rq` clean)
- **Setup**: GNOME Shell 46.0, Wayland, session `ubuntu:GNOME`. Monitors: `eDP-1` (laptop, primary) and `DVI-I-1` (UScreen Pro virtual screen on the tablet). Dash to Dock from `~/.local` (metadata version 9999).
- **Method**: read-only. Source reading, `gsettings get`, `journalctl`. No code, settings or shell restarts.
- **Status**: research only. The fix in section 4 was built in [experiment 07](experiment-07-per-screen-dock.md), the suggestions in section 5 in [experiment 10](experiment-10-usage-suggestions.md).

## 1. Why hiding the dock on one screen hides it on the other

Root cause: `_setDockVisibility(show)` (extension.js:644-654) writes Dash to Dock's single GSettings key `intellihide` (show = true, hide = false; `dock-fixed` forced false, `autohide` true). Every Dash to Dock dock (`DockedDash`, one per monitor because `multi-monitor=true`) listens to `changed::intellihide` (dash-to-dock docking.js:617) and calls `_updateVisibilityMode()` (docking.js:682), which copies the global value into its own `_intellihideIsEnabled`. So one write flips every dock.

`per-monitor-isolation=true` only isolates the *decision*: `_apply()` (extension.js:1293-1370) picks the focused screen via `getFocusedMonitor()`, reads that screen's rules, then writes the same global key. Docs 02 §2.2 and 08 §1.1 already recorded this limit.

Other problems found on the way:
1. Only the focused screen is ever evaluated. The other screen's dock is never computed; it just gets whatever the focused screen chose.
2. `_apply()` runs on focus change and workspace change only (extension.js:117-118). Moving a window from laptop to tablet without changing focus does not re-evaluate.
3. Rules are keyed by connector name, but UScreen's virtual connector changes between sessions: Nov 5 test used `DVI-I-2`, today it is `DVI-I-1`. `~/.config/dock-monitor-app-states.json` has an empty `DVI-I-2` entry and no `DVI-I-1` entry, so any tablet rule is lost after the name changes.
4. At 15:27:53 today `_updateMonitorsCache` timed out on DisplayConfig, `primaryConn` fell back to the literal `primary`, and `_checkAndMigrate` copied the legacy workspace states into `~/.config/dock-workspace-states/primary/`. The real laptop folder is `eDP-1/`. So a startup timeout writes rules under a fake screen name.
5. UScreen reconnects caused 18 monitor add/remove cycles between 15:40 and 16:10 today; each recreates Dash to Dock's docks.

## 2. Workspaces with the second screen

`org.gnome.mutter workspaces-only-on-primary` is **true** in his session (`ubuntu:GNOME` reads the `[org.gnome.mutter:ubuntu]` override in `10_ubuntu-settings.gschema.override:119`; a shell without `XDG_CURRENT_DESKTOP` misleadingly prints `false`). No user value in dconf. `dynamic-workspaces=false`, 4 workspaces.

Meaning: only the laptop screen changes workspace. Windows on the tablet are treated by Mutter as on all workspaces, so the tablet looks the same on every workspace. This matches what he saw.

## 3. Per-workspace settings with two screens, today

- The workspace rule is looked up as `(focused connector, laptop's active workspace)` (extension.js:1345). Focus on the tablet reads `DVI-I-1/<laptop workspace name>.state`, which never exists, so it falls to `default-workspace-state` ('show').
- Because the tablet never changes workspace, a per-workspace rule for the tablet has no real meaning: switching the laptop from workspace 1 to 2 changes which tablet rule applies, while the tablet content stays the same.
- Window counts used for the "empty workspace" fallback and `_syncWorkspaces` filter `!w.is_on_all_workspaces()` (extension.js:928, 1275, 1354). Tablet windows are on all workspaces, so they are always skipped.
- Net effect today: a laptop workspace switch re-evaluates only the focused screen and writes the global key, so the tablet dock follows the laptop's workspace rule.

## 4. Fix options

Dash to Dock exports `dockManager` for other extensions (dash-to-dock extension.js:6-7) with `allDocks` and `getDockByMonitor(i)` (docking.js:1742, 1810). Each dock has `monitorIndex`, `_intellihideIsEnabled`, `_autohideIsEnabled`, `_updateVisibilityMode()`, `_updateDashVisibility()`.

- **A. Patch `_updateVisibilityMode` per dock (pick).** Wrap `DockedDash.prototype._updateVisibilityMode` (prototype reached from any dock instance) so it uses Adaptive Dock's decision for `this.monitorIndex` instead of the global key, and stop writing `intellihide`. Covers docks recreated on hotplug, overview and Dash to Dock's own setting changes. Drawback: relies on a private method name; needs feature detection with fallback to today's global key, and a pinned/checked Dash to Dock version.
- **B. Set each dock's fields directly** and call `_updateDashVisibility()`. Smaller, but Dash to Dock overwrites the fields on any of its own setting changes, overview exit or hotplug, so the screens drift back in sync.
- **C. Upstream per-monitor intellihide in Dash to Dock.** Cleanest long term, slow and uncertain.
- **D. Fork Dash to Dock.** Full control, permanent maintenance cost.

With any option, the decision code must change too:
1. Evaluate every screen on each event: focused window if it is on that screen, else the top window on that screen (stacking order), else that screen's default.
2. Re-evaluate on `window-entered-monitor` / window `notify::monitor`.
3. Key the tablet by a stable name (monitor vendor/product/serial from DisplayConfig, or "UScreen virtual" for EVDI) with the connector as an alias, instead of `DVI-I-n`.
4. If DisplayConfig times out, retry instead of writing under `primary`.
5. When `workspaces-only-on-primary` is true, give non-primary screens one screen-wide default (no workspace dimension); per-workspace rules apply to the primary only. If it is false, per-workspace rules per screen.

Example after A: laptop plays a movie fullscreen (rule hide), tablet has Chrome (rule show). Laptop dock hides, tablet dock stays. Click into Chrome on the tablet: tablet re-evaluates (still show), laptop keeps its own state (hide) because its top window is still the movie.

## 5. Usage-based suggestions (design)

What exists: only in-memory session maps (`_perMonitorSession*`), and rule writes when a shortcut toggles with `persist-*-shortcut-state` (both false on his laptop). Nothing records usage.

Proposal:
- **Log** (append-only JSON lines, `~/.local/state/adaptive-dock/usage/YYYY-MM-DD.jsonl`, 14 days kept): `focus` (time, app id, screen, workspace, dock state, rule source) and `toggle` (time, app id, screen, workspace, from, to, whether a rule existed). Counts and durations only, no window titles.
- **Signal**: manual toggles are the main signal (a passive "dock was hidden" mostly reflects the existing rule). Suggest a rule for an app when there are at least 3 days of data, at least N toggles, and at least 70% go the same way; or when a rule exists and he keeps overriding it. Suggestions can be per screen when the laptop and tablet patterns differ.
- **Show**: a Suggestions page in prefs (Accept / Dismiss / Not now) plus a per-app history view (time used, % hidden, toggles each way, last 14 days). At most one quiet notification a day, or none, his choice.
- **His stated wishes (18 Dec)**: Claude hidden, YouTube Music hidden, Chrome hidden or sometimes hidden, most other apps mostly hidden. Today's rules on `eDP-1` say `com.google.Chrome`/`google-chrome` = show, two Chrome PWAs = hide, no Claude rule. The suggestion engine should treat his stated wishes as the starting rules (his call whether to set them now).
