# Adaptive Dock: Multi-Monitor Isolation Architecture

## Executive Summary

**Adaptive Dock** is a context-aware policy engine for GNOME Shell that dynamically manages dock visibility (specifically for **Dash to Dock** and **Ubuntu Dock**) based on active application focus, window characteristics, and workspace contexts.

Prior to this engineering initiative, Adaptive Dock operated entirely within a **global control domain**:
- Any dock visibility change triggered by window focus or keyboard shortcuts applied simultaneously to all attached displays.
- On-Screen Display (OSD) feedback notifications were broadcast globally across every monitor simultaneously.
- Session overrides, application-level persistence, and workspace-level baselines were unified across screens, preventing independent control when multitasking across multiple physical displays.

This project implements **Per-Monitor Isolation**, establishing each connected physical or virtual display as an autonomous dock control domain:
- **Focused-Monitor Resolution**: Shortcuts (`<Shift><Super>d` and `<Shift><Super>w`) evaluate the display containing the active focus window (or pointer location).
- **Localized OSD Scoping**: Notification pills appear strictly on the monitor initiating the state change.
- **Independent State Machine & Persistence**: Application rules, workspace baselines, and transient session overrides are segregated per screen (`eDP-1` for a built-in panel, vendor and product such as `USC-UScreen` for others), persisting across reboots and surviving display hotplug events.
- **Graceful Backward Compatibility**: Gated behind the `per-monitor-isolation` boolean GSettings key (enabled by default). When disabled, the extension reverts byte-for-byte to its legacy global behavior with zero regression.

---

## Architecture Navigation Map

The `docs/` directory documents every facet of this system for future maintainers and auditors:

| Document | Purpose |
|---|---|
| [01-repository-map.md](01-repository-map.md) | Comprehensive call graphs, signal connection lifecycles, and audit of global-assumption sites. |
| [02-multimonitor-investigation.md](02-multimonitor-investigation.md) | Technical findings report covering Mutter/Meta APIs, Dash to Dock internals, and GNOME Shell D-Bus interfaces with source citations. |
| [03-state-persistence-design.md](03-state-persistence-design.md) | Storage schema trade-offs (GSettings vs JSON vs per-monitor directory trees), atomic operations, migration, and hotplug pruning. |
| [04-osd-scoping.md](04-osd-scoping.md) | Deep dive into `Main.osdWindowManager`, D-Bus security constraints (`DBusSenderChecker`), and per-monitor vertical elevation clearance. |
| [05-experiments/](05-experiments/) | Experiment records: <br>• [01](05-experiments/experiment-01-display-config-connector-resolution.md): DisplayConfig D-Bus connector resolution.<br>• [02](05-experiments/experiment-02-dbus-showosd-security-restriction.md): ShowOSD D-Bus security restriction.<br>• [03](05-experiments/experiment-03-mutter-connector-to-index-mapping.md): Mutter connector-to-index mapping.<br>• [04](05-experiments/experiment-04-dock-actor-geometry-per-monitor.md): Dock actor geometry per monitor.<br>• [05](05-experiments/experiment-05-live-extension-multimonitor-osd-and-isolation.md): Live multi-monitor isolation and persistence.<br>• [06](05-experiments/experiment-06-two-screen-dock-and-usage-suggestions.md): Two-screen dock research.<br>• [07](05-experiments/experiment-07-per-screen-dock.md): Each screen's dock set on its own.<br>• [09](05-experiments/experiment-09-per-screen-settings.md): Settings for per-screen rules, old screen records, tests. (08 is on the `cleanup/2026-12` branch.) |
| [06-test-matrix.md](06-test-matrix.md) | Exhaustive test matrix covering single/multi-monitor, hotplug addition/removal, shortcut isolation, and fallback handling. |
| [07-migration-and-rollback.md](07-migration-and-rollback.md) | Step-by-step upgrade migration algorithm, failure modes, rollback procedures, and persistent data retention semantics. |
| [08-open-questions.md](08-open-questions.md) | Institutional knowledge tracking unverified assumptions, design limitations, and recommended future roadmap items. |
| [implementation-plan.md](implementation-plan.md) | Blueprint of code modifications across schemas, extension engine, and preferences UI (as planned, before building). |
| [HOW-IT-WORKS.md](HOW-IT-WORKS.md) | How the current code behaves: precedence, files, GSettings keys. Start here. |
| [merge-review-per-screen-dock.md](merge-review-per-screen-dock.md) | What merging the per-screen branch into `main` would bring, and the recommended plan. |
