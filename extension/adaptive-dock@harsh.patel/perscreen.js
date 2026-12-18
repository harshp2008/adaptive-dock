// Per-screen dock visibility bridge for Dash to Dock / Ubuntu Dock.
//
// Why this exists: Dash to Dock reads one global `intellihide` key for every
// monitor's dock, so writing that key (the old way) hid or showed the dock on
// all screens at once. Dash to Dock exports its `dockManager` "so it can be
// accessed by other extensions". Each dock copies the global key into its own
// `_intellihideIsEnabled` field inside `_updateVisibilityMode()`. This bridge
// wraps that method per dock instance (never the shared prototype) and puts a
// per-monitor value back after the original runs.
//
// If anything we rely on is missing (older/newer Dash to Dock, Ubuntu Dock
// without the export, docks not built yet), `available` is false and the
// caller falls back to the old global key. Revert: delete this file and the
// DockBridge lines in extension.js (see docs/05-experiments/experiment-07).

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const DOCK_UUIDS = ['dash-to-dock@micxgx.gmail.com', 'ubuntu-dock@ubuntu.com'];

export class DockBridge {
    constructor() {
        this._overrides = new Map(); // monitorIndex -> bool (true = shown/dodge windows)
        this._wrapped = new Map();   // dock -> destroy signal id
        this._mod = null;
        this._loading = false;
        this._destroyed = false;
        this._loadFailed = false;
    }

    load(onReady) {
        if (this._mod || this._loading || this._destroyed) return;
        for (const uuid of DOCK_UUIDS) {
            const ext = Main.extensionManager?.lookup(uuid);
            // Dash to Dock may enable after us (extensions enable in order), so do not
            // require it to be enabled here; `available` checks dockManager at use time.
            if (!ext?.dir) continue;
            const uri = ext.dir.get_child('extension.js').get_uri();
            this._loading = true;
            import(uri).then(mod => {
                this._loading = false;
                if (this._destroyed) return;
                if (!mod || !('dockManager' in mod)) {
                    this._loadFailed = true;
                    console.warn(`Adaptive Dock: ${uuid} has no dockManager export; using global dock setting`);
                    onReady?.(false);
                    return;
                }
                this._mod = mod;
                console.log(`Adaptive Dock: per-screen dock bridge connected to ${uuid}`);
                onReady?.(true);
            }).catch(e => {
                this._loading = false;
                this._loadFailed = true;
                console.warn(`Adaptive Dock: per-screen dock bridge failed (${e.message}); using global dock setting`);
                onReady?.(false);
            });
            return;
        }
        onReady?.(false);
    }

    _manager() {
        try {
            return this._mod?.dockManager ?? null;
        } catch (_e) {
            return null;
        }
    }

    _docks() {
        const dm = this._manager();
        const docks = dm?._allDocks;
        return Array.isArray(docks) ? docks : null;
    }

    _isUsable(dock) {
        return dock &&
            typeof dock._updateVisibilityMode === 'function' &&
            typeof dock._updateDashVisibility === 'function' &&
            dock._intellihide &&
            typeof dock._intellihide.enable === 'function' &&
            typeof dock._intellihide.disable === 'function' &&
            Number.isInteger(dock.monitorIndex);
    }

    get available() {
        const docks = this._docks();
        return !!docks && docks.length > 0 && docks.every(d => this._isUsable(d));
    }

    _wrap(dock) {
        if (this._wrapped.has(dock)) return;
        const proto = Object.getPrototypeOf(dock);
        const orig = proto?._updateVisibilityMode;
        if (typeof orig !== 'function') return;
        const bridge = this;
        dock._updateVisibilityMode = function () {
            orig.call(this);
            bridge._enforce(this);
        };
        let id = 0;
        try {
            id = dock.connect('destroy', () => this._wrapped.delete(dock));
        } catch (_e) {}
        this._wrapped.set(dock, id);
    }

    _enforce(dock) {
        if (this._destroyed) return;
        const want = this._overrides.get(dock.monitorIndex);
        if (want === undefined) return;
        const st = this._manager()?.settings;
        // Respect "always visible" (fixed) and manual-hide modes of Dash to Dock.
        if (st?.dockFixed || st?.manualhide) return;
        if (dock._intellihideIsEnabled === want) return;
        dock._intellihideIsEnabled = want;
        try {
            if (want) {
                dock._intellihide.enable();
                dock._intellihide.forceUpdate?.();
            } else {
                dock._intellihide.disable();
                dock._restoreUnredirect?.();
            }
            dock._updateDashVisibility();
        } catch (e) {
            console.warn(`Adaptive Dock: could not set dock on monitor ${dock.monitorIndex}: ${e.message}`);
        }
    }

    // Returns true when the dock on that monitor was set per screen.
    set(monitorIndex, show) {
        if (this._destroyed) return false;
        this._overrides.set(monitorIndex, !!show);
        const dock = this._docks()?.find(d => d.monitorIndex === monitorIndex);
        if (!this._isUsable(dock)) return false;
        this._wrap(dock);
        this._enforce(dock);
        return true;
    }

    state(monitorIndex) {
        const dock = this._docks()?.find(d => d.monitorIndex === monitorIndex);
        if (!dock) return undefined;
        return dock._intellihideIsEnabled;
    }

    // Drop overrides for monitors that no longer exist.
    prune(nMonitors) {
        for (const idx of [...this._overrides.keys()]) {
            if (idx >= nMonitors) this._overrides.delete(idx);
        }
    }

    // Put every dock back on Dash to Dock's own global setting.
    clearAll() {
        this._overrides.clear();
        for (const [dock, id] of this._wrapped) {
            try {
                if (id) dock.disconnect(id);
            } catch (_e) {}
            try {
                delete dock._updateVisibilityMode;
                dock._updateVisibilityMode();
            } catch (_e) {}
        }
        this._wrapped.clear();
    }

    destroy() {
        this.clearAll();
        this._destroyed = true;
        this._mod = null;
    }
}
