# Experiment 08: Codebase cleanup (dead code, layout, comments)

- **Date**: 2026-12-25, started 10:38 IST, ended 10:45 IST
- **Run**: work queue item `cleanup-adaptive-dock`, attempt 1, Claude Sonnet 5.6, unattended
- **Branch**: `cleanup/2026-12` (draft PR #4), stacked on `docs/ux-audit-2026-12-24` (PR #3)
- **Base**: `7fde0f8` (`main` `0cca966` plus PR #3's two docs commits)
- **Head**: the commit that carries this record; the changes under test end at `48ddc27`
- **Rule for the run**: no behaviour changes
- **Laptop**: `harsh` (main), HP Laptop 15-fd1xxx. Intel Core Ultra 7 155H, 16 cores / 22 threads,
  up to 4.8 GHz; Intel Arc (Meteor Lake-P); 22 GiB RAM + 8 GiB swap; 377 GB root disk, 51 GB free.
  Ubuntu 24.04.5 LTS, kernel 7.0.0-56-generic, GNOME Shell 46.0.
- **Tools**: git 2.43.0, gh 2.45.0, Node v24.24.0, gjs 1.80.2, Python 3.12.3, GLib 2.80.0,
  shellcheck 0.12.0 (through `uvx`), gortex 0.64.12

## Result

Removed seven unused files, added purpose comments where editing was allowed, and added the
architecture, status and index pages. The shipped folder `extension/` (tree `07d0799`) and
`install.sh` (blob `e32422f`) are identical before and after.

## Open branches and PRs, and what was left alone

| Branch or PR | Changes | What this run did |
|---|---|---|
| PR #3 `docs/ux-audit-2026-12-24` (draft) | `README.md`, its audit file and images | Based on it |
| `fix/per-screen-dock` (no PR; next item) | `extension.js`, `prefs.js`, `perscreen.js`, `monitorkey.js`, schema and compiled schema, `install.sh`, `tests/sandbox/`, `docs/00` to `08`, plan | Touched none of them |
| `feat/dock-geometry-redesign` (no PR) | Under `fix/per-screen-dock` | Covered by the line above |

A trial merge of `48ddc27` with `origin/fix/per-screen-dock` (`git merge-tree`) had no conflicts.

## Counts

`main` has no test suite, so **tests run: 0, before and after**. The checks below stand in.

| Check | Baseline (`7fde0f8`) | After |
|---|---|---|
| `bash -n` | 7 pass, 0 fail | 2 pass, 0 fail |
| `node --check` (as ES module) | 3 pass, 0 fail | 2 pass, 0 fail |
| Python compile | 1 pass, 0 fail | no Python files left |
| JSON parse | 2 pass, 0 fail | 1 pass, 0 fail |
| `xmllint` on the schema | 1 pass, 0 fail | 1 pass, 0 fail |
| `glib-compile-schemas --strict --dry-run` | 1 pass, 0 fail | 1 pass, 0 fail |
| **Total** | **15 pass, 0 fail, 0 skipped** | **7 pass, 0 fail, 0 skipped** |
| shellcheck | 1 warning (`install.sh:17`, SC2336) | the same 1 warning |
| Relative Markdown links | 5, 0 broken | 13, 0 broken |

Fewer files are checked after because the removed ones were among them.

**Not run**: `tests/sandbox/run.sh` (30 of 30 in experiment 07). It exists only on
`fix/per-screen-dock` and tests that branch's code, which this run does not change. It also needs the
installed Dash to Dock and local settings backups, and removes a fixed folder under `/tmp`. No
extension was loaded in a GNOME Shell; the unchanged tree hash is the evidence for behaviour.

## Dead code

Proof for each: no reference on any remote branch outside `legacy/` and `scripts/`
(`git grep`), no branch changes those folders, gortex shows no incoming references (the GTK3 window
class is instantiated only by its own script), `install.sh` and `make zip` take only `extension/`,
and nothing on the laptop runs the repository's copies (autostart, custom shortcuts, launchers, user
units, crontab). The one mention elsewhere is the "Not run" line of the 24 Dec UX audit, a dated
record, left as written.

| Removed | What it was |
|---|---|
| `legacy/dock-autohide-extension/` (2 files) | First prototype extension |
| `legacy/dock-manager-gtk3/dock-gui.py` | GTK3 settings tool |
| `legacy/dock-gui-yad.sh`, `legacy/app-dock-wrapper.sh` | yad settings tool and its launch wrapper |
| `scripts/` (3 files) | Shortcut and workspace toggle scripts |

To read one again: `git show 0cca966:<path>`.

No dependencies, feature flags or assets were unused.

## Organisation

Nothing was moved. After the removals the root holds only what has a reason to be there.
`install.sh` must stay where it is (the one-line installer fetches it by path). `prefs.js`
(1,104 lines here, 1,481 on `fix/per-screen-dock`) and `extension.js` (1,785 lines there) are the
oversized files; splitting waits for the merge.

## Comments

Added to `Makefile` and `uninstall.sh`. The JavaScript could not be edited. Audit for the pass after
the merge (no commented-out code and no TODOs on either branch):

| File | `main`: functions without a comment | `fix/per-screen-dock` |
|---|---|---|
| `extension.js` | 22 of 22 | 45 of 55 |
| `prefs.js` | 15 of 15 | 20 of 20 |
| `perscreen.js` | not on `main` | 10 of 13 |
| `monitorkey.js` | not on `main` | 0 of 1 |

`extension.js` and `prefs.js` also have no file header comment. Counts come from a pattern match on
declarations, so treat them as close, not exact.

## Unused members found but not removed (files off limits)

| Member | Where | Evidence |
|---|---|---|
| `AdaptiveDock._appState` | `extension.js:275` (`main`), `:1008` (branch) | gortex: no incoming references; `git grep`: definition only |
| `this._lastWasBypassed` | `extension.js`, both branches | Written, never read |
| `CHOICES` (alias of `WS_CHOICES`) | `prefs.js:13` | Redundant name, used once |
| `auto-elevate-dock` key | schema on the branch | Named in no JavaScript file; see N6 |

## NEEDS_DECISION (bugs; fixing any changes behaviour, so none were fixed)

All were found by reading the code. None was reproduced in a running shell, except that N4's cause
was confirmed in bash.

- **N1** `extension.js:267`: an app rule also matches any window id that contains the rule's id or is
  contained in it, so one app's rule can apply to another. Suggest exact match, or match only the
  known variants. Both branches.
- **N2** `extension.js:291`: `_updateOsdOffset` moves every on-screen message, including volume and
  brightness. Only with a non-zero offset. The branch adds a hook that resets the others.
- **N3** `extension.js:82`: `disable()` does not restore `intellihide`, `autohide`, `dock-fixed` or
  `require-pressure-to-show`, so the dock can stay hidden after the extension is off. Suggest saving
  the values in `enable()` and restoring them. Both branches.
- **N4** `install.sh:12`: run through `curl | bash`, `BASH_SOURCE` is empty and `$0` is `bash`, so
  "the script's folder" is the current folder. Run inside a clone, it installs the clone, not the
  release. Both branches.
- **N5** `prefs.js:345-351`: with dynamic workspaces off, adding a workspace raises `num-workspaces`
  and also asks the extension to append one, which may add two. **Not tested.** Both branches.
- **N6** `fix/per-screen-dock` schema: `auto-elevate-dock` is never read by name, though
  `docs/04-osd-scoping.md` describes it as a feature.

## NEEDS_HARSH

1. Licence: the README says GPL v3 and there is no `LICENSE` file. Add the GPL-3.0 text?
2. Before `fix/per-screen-dock` merges, replace the sample values in
   `docs/01-repository-map.md` and `docs/03-state-persistence-design.md` with invented ones
   (org audit item 13).
3. On the laptop, an old autostart entry still calls `$HOME/workspace-dock-toggle.sh`, which does
   not exist. Remove it, or restore the script with `git show 0cca966:scripts/workspace-dock-toggle.sh`.
   The audit also mentions a shortcut to a missing script; a search of the custom shortcuts today
   found none.

## Org audit items (adaptive-dock, 13)

| Items | State |
|---|---|
| 2, 6, 10, 11 | Done here |
| 1, 4, 5, 7, 8, 9, 13 | Waiting: their files are changed by `fix/per-screen-dock` |
| 3, 12 | Harsh |

Item 8 would also change what `make zip` packs, so it is a behaviour decision as well.

## Choices, and how to undo each

- **D1** Based on PR #3's branch, because both edit the README. Undo:
  `git rebase --onto origin/main 7fde0f8 cleanup/2026-12` (expect a small README conflict).
- **D2** Deleted the old files instead of adding a note beside them. Undo: revert the commit.
- **D3** Left every file `fix/per-screen-dock` changes, including `install.sh` and `docs/`.
- **D4** Ran read-only checks in place of a generated check script. The first attempt, a script
  written by a shell heredoc that cleaned up with `rm -rf`, was stopped by the laptop's command guard
  (rule `heredoc.posix:substitution-unverified`) before anything ran. The read-only commands write and
  delete nothing, so no sandbox or script was needed.
- **D5** Wrote down a rule for `metadata.json`'s `version` (see `docs/ARCHITECTURE.md`); the value is
  unchanged. Undo: revert `5e13c0a`.
- **D6** Numbered this record 08. The next item starts from a branch without it, so it should take 09.
- **D7** Marked the org audit list with today's date, not the 24 Dec written in the task.

No UI changed and this is not a mobile app, so the Material 3 Expressive rule does not apply.

## How to undo

Revert newest first, or any one alone:

| Commit | Change | Undo |
|---|---|---|
| `48ddc27` | README limits and doc links | `git revert 48ddc27` |
| `1555bd3` | Status page, experiment index | `git revert 1555bd3` |
| `5e13c0a` | Architecture page | `git revert 5e13c0a` |
| `0773f40` | Comments in `Makefile`, `uninstall.sh` | `git revert 0773f40` |
| `28f3579` | Removed `scripts/` | `git revert 28f3579` |
| `f210bb6` | Removed yad tool and wrapper | `git revert f210bb6` |
| `4a35408` | Removed GTK3 manager | `git revert 4a35408` |
| `9e11724` | Removed prototype extension | `git revert 9e11724` |

The README links to pages added by `1555bd3` and `5e13c0a`, so revert `48ddc27` before either.
The commits after `48ddc27` only add this record and the PR number.

## Done / to do / bugs

**Done**: baseline, dead code removal, layout review, comments on editable files, org audit items 2,
6, 10 and 11, architecture, status and index pages, README, final checks.

**To do** (after `fix/per-screen-dock` merges): comment `extension.js` and `prefs.js`, split both,
remove the unused members above, finish org audit items 1, 4, 5, 7, 8, 9 and 13.

**Bugs**: N1 to N6 above, open. UX audit B1 (broken, on the branch) is also open.
