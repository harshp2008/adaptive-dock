# Open Questions, Limitations & Research Notes

This document maintains an honest, institutional record of design limitations, unverified edge cases, and future exploration avenues.

---

## 1. Dash to Dock Upstream Limitations

### 1.1 Global `intellihide` in Dash to Dock / Ubuntu Dock
- **Limitation**: Dash to Dock binds every monitor's dock to one GSettings key, `intellihide`, and has no public per-monitor API.
- **Worked around** (experiment 07): `perscreen.js` sets each dock object separately, using Dash to Dock's exported `dockManager` and private members. If those change, Adaptive Dock falls back to the global key.
- **Still open**: check new Dash to Dock releases with `tests/sandbox/run.sh`; a per-monitor setting upstream would remove the need for the hook.

---

## 2. Platform & Display Server Edge Cases

### 2.1 Multi-GPU Display Server Reconfiguration
- **Status**: Unverified on multi-discrete-GPU hardware configurations.
- **Why**: The primary test environment is an integrated GPU with an external display over DisplayPort/DVI. Systems with heterogeneous GPU switching (NVIDIA Optimus / Prime offloading) may re-enumerate connectors on GPU switch.
- **Suggested Next Step**: Test on dual-GPU laptops toggling between hybrid and dedicated graphics modes.

### 2.2 No monitor at all
- **Status**: Tested (`tests/sandbox/run.sh zero`, experiment 09). Before the fix, rules were migrated to a made-up `eDP-1`.
- **Still open**: starting with no monitor and then connecting one is not tested; headless GNOME Shell cannot add a monitor later.

### 2.3 Old screen records
- **Status**: Implemented (experiment 09). Nothing is removed automatically, because a cable drop, sleep or undocking would cost the user their rules. The settings window lists screens that are not connected and offers Remove, Remove 30+ days old, Undo and Redo.
