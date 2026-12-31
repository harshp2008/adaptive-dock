# Experiment 10: Usage-based hide/show suggestions

- **Date**: 2026-12-31, from 09:52 IST
- **Branch**: `feat/usage-suggestions`, from `feat/per-screen-settings` at `3f43a59`.
- **Revert point**: `3f43a59`
- **Design**: [experiment 06, section 5](experiment-06-two-screen-dock-and-usage-suggestions.md)
- **Result**: in progress.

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

## Done / to do / bugs

**Done**: logger, engine, decisions with undo and redo, logging in the extension, unit and sandbox tests.

**To do**: Suggestions page in preferences, its test, documentation, pull request.

**Bugs**
- Without the per-screen bridge, moving focus between screens did not update the one dock setting. Fixed (`30c32f4`).
- The sandbox scenario `two` can fail 4 checks when no inotify instance is free. Fixed in the test helper (`30c32f4`).
