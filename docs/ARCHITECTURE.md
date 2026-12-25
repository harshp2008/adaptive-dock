# Architecture

This describes the code on `main`. Unmerged work adds files of its own; see the last section.

## Layout

| Path | What it is for |
|---|---|
| `extension/adaptive-dock@harsh.patel/` | Everything that ships. `make zip` packs this folder. |
| `extension/…/extension.js` | Runs inside GNOME Shell: decides and applies the dock state, handles shortcuts and on-screen messages. |
| `extension/…/prefs.js` | The preferences window (General, Apps and Workspaces pages). Runs in its own process. |
| `extension/…/schemas/` | The extension's GSettings keys, and their compiled form. |
| `extension/…/metadata.json` | Name, UUID, supported GNOME Shell versions, extension version. |
| `install.sh` | Installs from this clone, or downloads the latest release. Stays at the root: the README's one-line installer fetches it by that path. |
| `uninstall.sh` | Removes the installed extension. |
| `Makefile` | `make zip`, `make install`. |
| `docs/` | This file, the status list, experiment records and reviews. |

## How a dock state is decided

"Show" and "hide" are Dash to Dock's `intellihide` key. With autohide always on, `true` means the
dock stays visible until a window covers it, and `false` means it stays hidden.

`_apply()` in `extension.js` runs on focus and workspace changes and takes the first rule that fits:

1. The focused app is set to **Bypass**: keep the last state.
2. A shortcut override for this window or app, made in this session.
3. The app's saved rule (Show or Hide).
4. A shortcut override for this workspace, made in this session.
5. The workspace's saved rule.
6. No window focused but the workspace has windows: keep the last state.
7. Show.

With no window focused, a change waits 300 ms first, so launchers and popups do not flash the dock.

## Where things are stored

| What | Where | Written by |
|---|---|---|
| App rules | `~/.config/dock-app-states.json` | `prefs.js`; `extension.js` watches it |
| Workspace rules | `~/.config/dock-workspace-states/<workspace name>.state` | `prefs.js` |
| Options and shortcuts | GSettings, `org.gnome.shell.extensions.adaptive-dock` | `prefs.js` |
| Session overrides | Memory only; gone at logout | `extension.js` |

`prefs.js` cannot call into GNOME Shell, so the two talk through GSettings: `prefs.js` raises
`request-add-workspace` to ask for a new workspace, and `extension.js` publishes `workspace-list`
for the Workspaces page.

The dock is found through the `dash-to-dock` or `ubuntu-dock` settings schema. Besides
`intellihide`, the extension sets `dock-fixed` off, `autohide` on and `require-pressure-to-show`
from its hover-reveal switch.

## Checks

There are no automated tests on `main`. These checks write nothing:

```bash
git ls-files '*.sh' | xargs -n1 bash -n
git ls-files '*.sh' | xargs uvx --from shellcheck-py shellcheck
for f in extension/*/*.js; do node --input-type=module --check < "$f"; done
glib-compile-schemas --strict --dry-run extension/*/schemas
python3 -m json.tool extension/*/metadata.json > /dev/null
```

A syntax check does not load the extension. Test behaviour in a nested or headless GNOME Shell, not
in the session you are using.

## Releases

- Releases are GitHub releases tagged `vX.Y.Z`.
- The asset must be named `adaptive-dock@harsh.patel.shell-extension.zip` (what `make zip` writes);
  `install.sh` downloads that name. Delete an old zip first: `zip -r` adds to an existing archive.
- `version` in `metadata.json` is GNOME's whole-number extension version, not the release number.
  Raise it by one in any release that changes the extension. (`v1.0.2` shipped without a raise, so
  it and `v1.0.1` are both version 2.)

## Unmerged work

`fix/per-screen-dock` adds `perscreen.js` (sets each screen's dock separately), `monitorkey.js`
(stable screen names), a headless two-screen test under `tests/sandbox/`, and design documents
under `docs/`. Update this file when it merges.
