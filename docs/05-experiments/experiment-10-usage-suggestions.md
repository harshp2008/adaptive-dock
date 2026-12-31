# Experiment 10: Usage-based hide/show suggestions

- **Date**: 2026-12-31, 09:52 to 10:21 IST
- **Pull request**: [#6](https://github.com/harshp2008/adaptive-dock/pull/6) (draft), into `feat/per-screen-settings`
- **Branch**: `feat/usage-suggestions`, from `feat/per-screen-settings` at `3f43a59`. Code and tests at `a079159`; later commits are documentation.
- **Revert point**: `3f43a59`
- **Design**: [experiment 06, section 5](experiment-06-two-screen-dock-and-usage-suggestions.md)
- **Result**: built and tested with made-up logs. 280 of 280 automated checks pass. Nothing was installed, and no setting or rule file of the live session was written.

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

## What was built

| Part | Where | Commit |
| --- | --- | --- |
| Usage log: writing, reading, limits, clearing | `usagelog.js` | `ac8431d` |
| Suggestion engine and per-app totals | `suggest.js` | `546c500` |
| Accept, Not now, Dismiss with undo and redo | `suggeststore.js` | `1647089` |
| Logging in the extension, keys `usage-logging`, `usage-cleared` | `extension.js`, schema | `c076860` |
| Suggestions page | `prefs-suggestions.js` | `07599f2` |

How it behaves: [HOW-IT-WORKS, usage log and suggestions](../HOW-IT-WORKS.md#usage-log-and-suggestions).

## Tests

Final run at `a079159`, 10:15:15 to 10:18:43 IST. Load average 1.5 to 3.6, with 13 `claude` processes on the laptop. Durations are not performance measurements.

| Run | Checks | Passed | Failed | Skipped | Took |
| --- | --- | --- | --- | --- | --- |
| `tests/unit/run.sh` (test 41, usagelog 24, suggest 26, suggeststore 22) | 113 | 113 | 0 | 0 | 2 s |
| `run.sh two` | 36 | 36 | 0 | 0 | |
| `run.sh upgrade` | 6 | 6 | 0 | 0 | |
| `run.sh legacy` | 20 | 20 | 0 | 0 | |
| `run.sh zero` | 14 | 14 | 0 | 0 | |
| `run.sh usage` (new) | 18 | 18 | 0 | 0 | |
| `run.sh open` | 2 | 2 | 0 | 0 | |
| all six scenarios | 96 | 96 | 0 | 0 | 165 s |
| `prefs.sh` (43 before, 28 new) | 71 | 71 | 0 | 0 | 41 s |
| **Total** | **280** | **280** | **0** | **0** | |

No Adaptive Dock errors in any sandbox log.

**Baseline before any change** (`3f43a59`): unit 41/41, settings window 43/43, sandbox 71 of 75 on the first run (`two` 29/33) and `two` 33/33 on the second (bug B2).

**Do the new tests catch bugs?** T13 failed against the old de-duplication key before the fix. The usage scenario changes settings from a separate `gsettings` process, as the settings window does, so a key the extension never hears would fail it.

**Not tested**: real use over days, the real tablet, the installer, an actual lock screen or suspend (disabling is tested), X11, GNOME 47 to 50, Ubuntu Dock.

## Bugs

| Id | Bug | State |
| --- | --- | --- |
| B1 | Without the per-screen dock bridge, moving focus between screens did not update the one dock setting | Fixed (`30c32f4`), on the per-screen branch before this one |
| B2 | Sandbox scenario `two` could fail 4 checks. The rule-file watch falls back to slow polling when no inotify instance is free (limit 128, 132 open), and the test relied on it | Fixed in the test helper (`30c32f4`) |
| B3 | Two monitors of one make had the same name on the new page | Fixed before commit (`07599f2`) |
| B4 | A rule value the dock ignores (such as `true`) would have stopped suggestions for that app | Fixed (`68fb0a3`) |
| N7 | If the extension has never run with isolation on, a rule set for a second screen from the settings window creates the per-screen file, and the main screen then never takes over the old single-screen rules | Open. Found by reading `screenstore.js`; not reproduced |
| N1, N3, N4, N5; UX audit C1-C6, U1, P1-P3 | From earlier runs. N1 (substring matching) also decides which rule a suggestion sees | Open |

## Design choices (each one can be undone)

| Id | Choice | Undo |
| --- | --- | --- |
| D1 | Recording is **off** until turned on. This is a public extension, and an upgrade should not start a log by itself | Schema default of `usage-logging` to `true` |
| D2 | The log holds time, app ids, screen, dock state and app rule. The design also listed workspace and rule source: neither is needed, and workspace names are typed by the person | Add the field in `usagelog.js` (`_event`, `parseLine`) |
| D3 | All of a window's app ids are logged (up to 5), so the suggestions match rules the same way the dock does | Keep only `ids[0]` in `cleanIds` |
| D4 | 5 presses (the design said N), on 3 different days **with presses**, 70% one way | `OPTIONS` in `suggest.js` |
| D5 | Presses under 15 s apart are one decision; a peek and back counts for nothing | `burstSeconds: 0` |
| D6 | Only presses made while the current rule was in force count, so changing a rule starts afresh | Drop the `t.rule === current` filter |
| D7 | Not now lasts 7 days. Dismiss is for good, with "Allow again" on the page | `SNOOZE_DAYS`; remove `restoreDismissed` |
| D8 | The stated wishes are **not** built into the public code. They are an optional local file, offered on the page and applied only by Accept | Remove `loadWishes` |
| D9 | No notification. The design allowed "at most one a day, or none" | Nothing to undo |
| D10 | The history view is a plain list of up to 20 apps | Remove `historyGroup` |
| D11 | The Shell only writes the log; the engine runs in the settings window | None needed |
| D12 | Undo and redo: each Accept, Not now, Dismiss and Allow again is one action by hand with nothing automatic after it, so it is one step. Undo and redo keep a rule changed since, and say so. A Not now whose days are over cannot be undone or redone | `suggeststore.js`, `Decisions` |
| D13 | Clear history asks first and has no undo: deleting a log should delete it | Move the files to a holding folder in `Log.clear` |
| D14 | App rule matching moved to `screenstore.resolveApp`, shared with the engine. Same behaviour, except that an id such as `constructor` no longer matches an empty rule list | Revert the `extension.js` part of `1647089` |
| D15 | The settings window follows the GNOME guidelines and libadwaita. The Material 3 Expressive rule is for mobile apps | None needed |

## How to undo

- Everything: close the pull request, or `git revert` the commits down to `3f43a59`.
- On a machine that ran it: turn **Record app usage** off; delete `~/.local/state/adaptive-dock/` and `~/.config/dock-suggestion-wishes.json`. An older version ignores both, and the two new settings keys.
- An accepted suggestion is an ordinary app rule: change it on the `Apps` page.
- Nothing to undo on the laptop from this run.

## Run notes

- The command guard stopped two scripts whose text it read as a redirect to a path it could not resolve. The first was rerun with a literal path; the documentation edits of the second were made with the file editor.

## Done / to do / bugs

**Done**: logger, engine, decisions with undo and redo, logging in the extension, Suggestions page, unit, sandbox and settings-window tests, documentation.

**To do**
- Merge after the `feat/per-screen-settings` pull request, then try with real use for a week and tune the thresholds.
- Optional quiet notification, if wanted.
- Fix N7, N1, N3, N4, N5 and the UX audit findings.
- When PR #4 merges: update its `docs/STATUS.md` and `docs/05-experiments/README.md`.

**Needs your decision**
- Whether to add your stated wishes to `dock-suggestion-wishes.json` (D8).
- Still open from experiment 09: merging `fix/per-screen-dock` into `main`, and the text already public in history.
