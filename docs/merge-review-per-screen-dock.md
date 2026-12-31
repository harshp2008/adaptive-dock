# Merge review: `fix/per-screen-dock` into `main`

Written 2026-12-31. `main` at `1d9306e`, `fix/per-screen-dock` at `94a5a6f`, common ancestor `0cca966`. This branch (`feat/per-screen-settings`) sits on top of `fix/per-screen-dock`.

**The merge itself is waiting for your decision.** Nothing was merged into `main` or into `fix/per-screen-dock`.

Added later the same day: `feat/usage-suggestions` sits on top of this branch ([experiment 10](05-experiments/experiment-10-usage-suggestions.md)). It also fixes one bug of the per-screen work: without the per-screen dock bridge, moving focus between screens did not update the dock setting.

## Recommendation

1. Merge the `feat/per-screen-settings` pull request into `fix/per-screen-dock`.
2. Install that and use it for a few days with the tablet ([checks below](#before-merging-check-on-the-real-hardware)).
3. Open a pull request from `fix/per-screen-dock` to `main` and **squash merge** it.
4. Then merge draft PRs #3 and #4, resolving `README.md`.

Do **not** try to split the unfinished "geometry" work off first. It is not what its name says.

## What the merge brings

27 files, +3864 / -261 lines before this branch's work.

| Commit | What it really is | Size | Can it be left out? |
| --- | --- | --- | --- |
| `5577dda` | On-screen messages lifted above the dock; dock edge settings bound straight to Dash to Dock | 4 files, +274 / -110 | Not cleanly: the next commit builds on the same code |
| `db78ea3` | Installer checks for Dash to Dock / Ubuntu Dock; shorter settings text | 2 files, +112 / -11 | Yes. Its `install.sh` part reverts cleanly |
| `670d7fd` "wip: dock geometry redesign" | **The whole multi-screen feature**: per-screen rules and migration, screen tracking, settings pages, default workspace state, saved shortcut toggles, Space Bar menu item, design docs. Only 3 changed lines concern geometry | 18 files, +2359 / -117 | No. The per-screen fix is built on it |
| `a970967` | Experiment 06 (research) | 1 doc | Harmless |
| `3170c99`, `94a5a6f` | The per-screen dock fix and experiment 07 | 11 files | This is the point of the merge |

`feat/dock-geometry-redesign` on origin is `670d7fd`, so it holds nothing that `fix/per-screen-dock` lacks.

## Behaviour changes for someone upgrading from v1.0.2

- **Dock edge settings are no longer forced.** `main` writes `autohide = true` and sets `require-pressure-to-show` from `edge-hover-reveal` on every change. The branch writes neither; two switches in the settings window edit them directly. A user keeps whatever `main` last wrote. `edge-hover-reveal` no longer does anything.
- **Per-screen isolation is on by default.** Existing rules are copied to the main screen (tested by `run.sh upgrade`). Other screens start at the default, where before they followed the main screen.
- **`install.sh` can now change other extensions.** In a terminal it offers to disable Ubuntu Dock, or to download and install the latest Dash to Dock from GitHub without a checksum; the default answer is yes. Piped from `curl` it only prints advice.
- **Space Bar integration is on by default.** It adds a menu item through Space Bar's private objects. It has no automated test.
- **Private APIs.** The per-screen dock depends on Dash to Dock internals (`perscreen.js`), with a fallback to the global setting. Only Dash to Dock on GNOME 46 is tested, while `metadata.json` declares 46 to 50.

## Conflicts

| Merge with | Result on 2026-12-31 |
| --- | --- |
| `main` | Clean. This branch already contains `main` and rewrites its README and `HOW-IT-WORKS.md` for per-screen behaviour |
| `docs/ux-audit-2026-12-24` (PR #3) | `README.md` only |
| `cleanup/2026-12` (PR #4) | `README.md` only. No extension code is touched by #3 or #4 |

If `fix/per-screen-dock` goes to `main` without this branch, the text merges cleanly but `main`'s README would still say there is no per-screen behaviour, and the branch's settings window would ship with its broken screen selector (below).

After #4 merges, its `docs/STATUS.md` needs updating: B1, N6, the settings controls and the `LICENSE` file are done here.

## Why squash

- Earlier commits on the branch hold text that is no longer in the files: personal names used as examples in two design docs, and co-author trailers. A squash merge keeps them out of `main`'s history. The branches that hold them are already public, so this limits spread and removes nothing.
- The cost: `main` loses the step-by-step history, which stays on the branch. Keep the branch.

## Bugs

Fixed on this branch, so merge it first:

| Bug | Effect on `fix/per-screen-dock` alone |
| --- | --- |
| Settings screen selector never appears (UX audit B1) | Rules for a second screen cannot be set; the window saves under a name the extension never reads |
| No screen connected | Rules were migrated to a made-up `eDP-1` |
| `Default` chosen on the main screen | The older single-screen rule came back |
| Rule file that cannot be parsed | Overwritten with an empty one |
| Workspace renamed in settings | Only the old single-screen rule moved |
| `/` in a workspace name, isolation off | Saved rule never applied |
| `auto-elevate-dock` (N6) | Setting ignored |

Still open, and also true of `main`: N1 (an app rule also matches ids that contain it), N3 (disabling leaves the dock settings as last set), N4 (the one-line installer installs from the current folder if it holds the source), N5 (adding a workspace may add two; untested), and UX audit C1 to C6, U1, P1 to P3. The merge fixes N2 (the message offset moving volume and brightness pop-ups).

## Before merging, check on the real hardware

The headless tests use two virtual monitors. They cannot cover the tablet over USB.

1. Back up `~/.config/dock-monitor-app-states.json`, `~/.config/dock-app-states.json` and `~/.config/dock-workspace-states/`.
2. Install from a checkout of the merged branch with `./install.sh`, then log out and in.
3. Settings: both screens appear under **Configuring Display**, with their real names.
4. Set a rule on the tablet, unplug it, plug it in: the rule still applies.
5. With the tablet unplugged, it is listed under **Screens not connected**. Do not remove it, or remove it and press **Undo**.
6. Shortcuts act on the screen with the focused window only.

## Undoing the merge later

A squash merge is one commit: `git revert <sha>` on `main`. Users who already upgraded keep their old rule files, which the branch never changes during migration.
