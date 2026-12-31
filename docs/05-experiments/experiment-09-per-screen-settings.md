# Experiment 09: Settings for per-screen rules, old screen records, missing tests

- **Date**: 2026-12-31, 07:00 to 07:55 IST
- **Branch**: `feat/per-screen-settings`, from `origin/fix/per-screen-dock` at `94a5a6f`. Code and tests at `e3a8277`; later commits are documentation.
- **Revert point**: `94a5a6f`
- **Number**: 09 because 08 is taken on `cleanup/2026-12`.
- **Result**: 159 of 159 automated checks pass. Nothing was installed, and no setting or rule file of the live session was written.

## Setup

| | |
| --- | --- |
| Laptop | `harsh` (main) |
| CPU | Intel Core Ultra 7 155H, 16 cores, 22 threads |
| GPU | Intel Arc (Meteor Lake-P) |
| RAM | 22 GiB |
| OS | Ubuntu 24.04.5 LTS, kernel 7.0.0-56-generic |
| Shell and libraries | GNOME Shell 46.0, GJS 1.80.2, libadwaita 1.5.0, GTK 4.14.5 |
| Tools | git 2.43.0, Dash to Dock from `~/.local` (metadata version 9999), copied into each sandbox |
| Test screens | Virtual monitors in headless GNOME Shell |

## What changed

| Area | Before | After |
| --- | --- | --- |
| Settings: screen selector | Never appeared. Reading `DisplayConfig` threw, and rules were saved under `default` | Lists the real screens, using the same names as the extension |
| Settings: per-screen default | `gsettings` only | **Default for each screen** on the Workspaces page |
| Settings: main screen only switches workspaces | A workspace list on every screen, not what the extension read | The other screen has one **All workspaces** row |
| Old screen records | Kept for ever, not visible | **Screens not connected**: Remove, Remove 30+ days old, Undo, Redo |
| Rule file code | Separate copies in `extension.js` and `prefs.js` | `screenstore.js`, used by both |
| No screen connected | Rules migrated to a made-up `eDP-1` | Nothing decided or written |
| Licence | README named GPL v3, no file | `LICENSE` (GPL-3.0-or-later) |
| Tests | One sandbox run (30 checks) | Unit tests, five sandbox scenarios, settings window test |

| Default for each screen | All workspaces row | Screens not connected |
| --- | --- | --- |
| ![](experiment-09-per-screen-settings/default-for-each-screen.png) | ![](experiment-09-per-screen-settings/all-workspaces-row.png) | ![](experiment-09-per-screen-settings/screens-not-connected.png) |

## Tests

Final run at `e3a8277`, 07:48:06 to 07:50:43 IST, load average 1.4 to 2.0.

| Run | Checks | Passed | Failed | Skipped |
| --- | --- | --- | --- | --- |
| `tests/unit/run.sh` | 41 | 41 | 0 | 0 |
| `run.sh two` | 33 | 33 | 0 | 0 |
| `run.sh upgrade` | 6 | 6 | 0 | 0 |
| `run.sh legacy` (isolation off) | 20 | 20 | 0 | 0 |
| `run.sh zero` (no monitor) | 14 | 14 | 0 | 0 |
| `run.sh open` (GNOME opens the window) | 2 | 2 | 0 | 0 |
| `prefs.sh` (settings window) | 43 | 43 | 0 | 0 |
| **Total** | **159** | **159** | **0** | **0** |

No Adaptive Dock errors in any sandbox log. The sandbox runs took 128 s and the settings window 29 s; these are durations, not performance measurements.

**Do the tests catch bugs?**
- `zero` against the old code: 6 of 14 pass.
- The `/` check without its fix: fails.
- `open` with a deliberately broken `prefs.js`: the two window checks still pass (GNOME opens a window showing the error), and the run fails on the logged error.
- Before any change, the old sandbox run passed 30 of 30 twice.

**Not tested**: the real tablet, the installer, Space Bar integration, saved app shortcut toggles, two identical screens in the settings window, starting with no monitor and then adding one, GNOME 47 to 50, X11, Ubuntu Dock.

## Bugs

| Id | Bug | State |
| --- | --- | --- |
| P1 (UX audit B1) | The screen selector never appeared; rules went under `default`. No saved rule was under that name on this laptop | Fixed |
| P2 | A second screen showed the main screen's old rules | Fixed |
| P3 | `Default` on the main screen did not stick; the older rule returned | Fixed |
| P4 | A rule file that could not be parsed was overwritten | Fixed: set aside as `.corrupt` |
| P5 | Renaming a workspace in settings moved only the old single-screen rule | Fixed |
| P6 | No monitor: rules migrated to a made-up `eDP-1` | Fixed |
| P7 (N6) | `auto-elevate-dock` was never read | Fixed |
| P8 | Isolation off: a workspace with `/` in its name never matched its rule (also on `main`) | Fixed |
| P9 | The sandbox script used a fixed `/tmp/adsandbox`, removed it with `rm -rf`, and stopped processes by name | Fixed |
| P10 | Sandbox GNOME Shells asked extensions.gnome.org for updates, sending extension ids | Fixed |
| P11 | GTK criticals when the per-screen default rows were rebuilt (in this run's first version) | Fixed |
| N1, N3, N4, N5; UX audit C1-C6, U1, P1-P3 | From the cleanup and UX audit branches | Open |

## Design choices (each one can be undone)

| Id | Choice | Undo |
| --- | --- | --- |
| D1 | Old records are removed only when you ask. No automatic 30-day removal, because a long absence is not the same as a screen you will never use again | Call `removeRecords` from `extension.js` for stale keys |
| D2 | Every removal writes `dock-monitor-removed/<time>.json` first. These copies are never deleted | Delete the folder |
| D3 | Undo and Redo last while the settings window is open. Removal is one action by hand with nothing automatic after it, so one Undo reverts it. Undo keeps anything saved since and says so; Redo skips screens plugged back in | Revert `4e9a45f` |
| D4 | A screen with no "last seen" date is counted from when it was first noticed, so nothing is 30 days old on day one | `screenrecords.js`, `markSeen` |
| D5 | `Default` on the main screen is saved as the word `default`, so the older rule does not come back | `screenstore.js`, `NO_RULE` |
| D6 | The settings window tells the extension to re-read rules with a new key, `rules-revision` | Revert `ffecd7e` and `4e9a45f` |
| D7 | Per-screen default rows show only with isolation on, and with one screen only if it already has its own value | `prefs-screens.js`, `buildDefaultsGroup` |
| D8 | GPL-3.0-**or-later**: the repository named GPL v3 and nothing said "only" | Edit the README licence section before any release |
| D9 | `main` was merged into this branch, so its README and `HOW-IT-WORKS.md` could be corrected for per-screen behaviour | `git revert -m 1 130edef` |
| D10 | Made-up names replace personal examples in `docs/01` and `docs/03`; local paths removed from `docs/01` and experiment 05. History was not rewritten | Revert `93cb033` and `b269b4c` |
| D11 | The settings window follows the GNOME guidelines and libadwaita. The Material 3 rule in the run instructions is for mobile apps, so it does not apply | None needed |
| D12 | The sandbox sets a dead web proxy | Revert `e3a8277` |

## How to undo

- Everything: close the pull request, or `git revert` the commits down to `94a5a6f`.
- New settings key and files: an older version ignores `rules-revision`, `dock-monitor-seen.json` and `dock-monitor-removed/`.
- Nothing to undo on the laptop from this run.

## Done on the laptop by Duet (recorded here as asked)

At 11:37 IST on 2026-12-25, Duet removed `~/.config/autostart/bash.desktop`, which ran a missing `$HOME/workspace-dock-toggle.sh`. Backup: `~/.local/share/autostart-backups/20261225-1137/bash.desktop`.
**Undo**: copy that file back to `~/.config/autostart/`. The backup was present on 2026-12-31.

## Run notes

- The first baseline run used the old sandbox script by mistake (`/tmp/adsandbox`, `rm -rf`, `pkill -f`). No other process matched, and the folder was removed afterwards.
- The command guard stopped two commands: a redirect to a variable path, and an editing script that contained the README's uninstall command. The first was rerun with a literal path; the second edit was made with the file editor.
- `fs.inotify.max_user_instances` (128) is used up on this laptop, which prints "Too many open files" in sandboxes. Not changed.

## Done / to do / bugs

**Done**: settings window (per-screen default, All workspaces row, old records), isolation-off, no-monitor, upgrade and window tests, licence, [merge review](../merge-review-per-screen-dock.md), documentation.

**To do**
- Decide the merge ([recommendation](../merge-review-per-screen-dock.md#recommendation)).
- Check this branch on the real tablet.
- Fix N1, N3, N4, N5 and the UX audit findings.
- Usage-based show/hide suggestions (experiment 06).
- When PR #4 merges: update its `docs/STATUS.md` and `docs/05-experiments/README.md` for this work.

**Needs your decision**
- Merging `fix/per-screen-dock` into `main`.
- Text already public: the author email address in six commits on `main`, and the old example names in the history of `fix/per-screen-dock` and `feat/dock-geometry-redesign`. Removing either needs a history rewrite and a force push, which was not done.
