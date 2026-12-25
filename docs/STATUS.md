# Status

Last updated 25 Dec 2026.

## Where the code is

| Branch | State |
|---|---|
| `main` | Released as `v1.0.2`. One dock setting for all screens. |
| `fix/per-screen-dock` | Per-screen dock (experiments 06 and 07), on top of unfinished dock geometry work. Not merged. |
| `docs/ux-audit-2026-12-24` | Review of the preferences window. Draft PR #3. |
| `cleanup/2026-12` | Dead code, comments and docs ([experiment 08](05-experiments/experiment-08-codebase-cleanup.md)). Draft PR #4, not merged. |

## Done

- Per-app and per-workspace rules, Bypass, two shortcuts, on-screen messages, session overrides.
- Per-screen dock, on `fix/per-screen-dock` only.
- Removed the pre-extension prototypes and scripts (experiment 08).

## To do

- Decide how `fix/per-screen-dock` reaches `main`, with or without the geometry work under it.
- Add tests to `main`.
- After that merge: comment `extension.js` and `prefs.js`, split `prefs.js`, remove the unused
  members listed in experiment 08.
- Settings window: per-screen default, and an "All workspaces" row for a second screen.
- Usage-based show/hide suggestions (design in experiment 06).
- Add a `LICENSE` file (the README says GPL v3).

## Open bugs

N numbers are described in experiment 08. They were found by reading the code and need a decision
because fixing them changes behaviour.

| Id | Where | Bug |
|---|---|---|
| B1 ([UX audit](ux-audit-2026-12-24.md)) | `fix/per-screen-dock` | The per-screen selector never appears in the settings window. |
| N1 | both | An app rule also applies to apps whose id contains, or is contained in, the rule's id. |
| N2 | `main` | The message offset also moves GNOME's volume and brightness pop-ups. |
| N3 | both | Disabling or uninstalling leaves the dock settings as the extension last set them. |
| N4 | both | The one-line installer installs from the current folder if it holds a copy of the source. |
| N5 | both | Adding a workspace from settings may add two when dynamic workspaces are off. Not tested. |
| N6 | `fix/per-screen-dock` | The `auto-elevate-dock` setting is never read. |

The UX audit's other findings (C1 to C6, U1, P1 to P3) are also open.
