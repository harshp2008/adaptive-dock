import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import Shell from 'gi://Shell';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {DockBridge} from './perscreen.js';
import {stableMonitorKey} from './monitorkey.js';
import * as Store from './screenstore.js';
import * as Records from './screenrecords.js';
import * as Usage from './usagelog.js';
import {ALL_SCREENS} from './suggest.js';

// Legacy / global persistence paths
const APP_STATES = GLib.build_filenamev([GLib.get_user_config_dir(), 'dock-app-states.json']);
const WS_DIR = GLib.build_filenamev([GLib.get_user_config_dir(), 'dock-workspace-states']);

// Per-monitor structured persistence paths
const MONITOR_APP_STATES = GLib.build_filenamev([GLib.get_user_config_dir(), 'dock-monitor-app-states.json']);

const SCHEMAS = ['org.gnome.shell.extensions.dash-to-dock', 'org.gnome.shell.extensions.ubuntu-dock'];

export default class AdaptiveDock extends Extension {
    enable() {
        this._settings = this._getDockSettings();
        if (!this._settings) {
            console.warn('Adaptive Dock: Dash to Dock / Ubuntu Dock not found');
            return;
        }
        this._wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        this._tracker = Shell.WindowTracker.get_default();

        // 1. Load legacy and per-monitor persistent stores
        this._appStates = {};
        this._monitorAppStates = { version: 1, monitors: {} };
        this._loadAppStates();
        this._loadMonitorAppStates();

        // 2. In-memory session state maps (legacy global domain)
        this._sessionAppStates = new Map();
        this._sessionWindowStates = new Map();
        this._sessionWorkspaceStates = new Map();
        this._windowSignals = new Map();
        this._lastWasBypassed = false;
        this._deferTimeoutId = null;
        this._lastNonBypassedShowState = this._settings.get_boolean('intellihide');

        // 3. Per-monitor in-memory session state and cache maps
        this._perMonitorSessionAppStates = new Map();
        this._perMonitorSessionWindowStates = new Map();
        this._perMonitorSessionWorkspaceStates = new Map();
        this._perMonitorLastShowState = new Map();
        this._connectorToIndex = new Map();
        this._indexToConnector = new Map();
        this._activeConnectors = new Set();
        this._primaryConnector = null;
        // Storage keys: built-in panels keep their connector (eDP-1), other screens use
        // vendor-product (e.g. USC-UScreen) because virtual/EVDI connector names change.
        this._hwConnectorToKey = new Map();
        this._monitorsResolved = false;
        this._monitorRetryId = null;
        this._monitorRetryCount = 0;
        this._applyIdleId = null;
        this._dockRebuildId = null;
        this._connectedNames = new Set();
        this._dockBridge = new DockBridge();
        try {
            this._mutterSettings = new Gio.Settings({schema_id: 'org.gnome.mutter'});
        } catch (_e) {
            this._mutterSettings = null;
        }

        // 4. Multi-monitor enumeration and tracking
        this._kb = this.getSettings('org.gnome.shell.extensions.adaptive-dock');
        this._initMonitorTracking();
        this._checkAndMigrate();
        this._monitor = Gio.File.new_for_path(APP_STATES).monitor_file(Gio.FileMonitorFlags.NONE, null);
        this._monId = this._monitor.connect('changed', () => {
            this._loadAppStates();
            if (!this._isIsolationEnabled()) this._apply(true);
        });

        this._perMonitorFileMonitor = Gio.File.new_for_path(MONITOR_APP_STATES).monitor_file(Gio.FileMonitorFlags.NONE, null);
        this._perMonitorMonId = this._perMonitorFileMonitor.connect('changed', () => {
            this._loadMonitorAppStates();
            if (this._isIsolationEnabled()) this._apply(true);
        });

        // 6. Settings and Keybindings
        try {
            Main.wm.removeKeybinding('toggle-dock');
        } catch (_e) {}
        try {
            Main.wm.removeKeybinding('toggle-workspace-dock');
        } catch (_e) {}

        Main.wm.addKeybinding('toggle-dock', this._kb, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, () => this._toggleApp());

        Main.wm.addKeybinding('toggle-workspace-dock', this._kb, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, () => this._toggleWorkspace());

        this._edgeRevealId = this._kb.connect('changed::edge-hover-reveal', () => this._apply(true));
        this._defaultWsStateId = this._kb.connect('changed::default-workspace-state', () => this._apply(true));
        this._isolationSettingId = this._kb.connect('changed::per-monitor-isolation', () => {
            // Legacy (non-isolated) mode drives every dock through the global key again.
            if (!this._isIsolationEnabled()) this._dockBridge?.clearAll();
            this._checkAndMigrate();
            this._apply(true);
        });

        // Intercept system OSD displays to ensure system level indicators (volume, brightness)
        // are never affected by notification offsets.
        if (Main.osdWindowManager && typeof Main.osdWindowManager._showOsdWindow === 'function') {
            this._origShowOsdWindow = Main.osdWindowManager._showOsdWindow;
            Main.osdWindowManager._showOsdWindow = (monitorIndex, icon, label, level, maxLevel) => {
                if (level !== null && level !== undefined) {
                    const osd = Main.osdWindowManager._osdWindows?.[monitorIndex];
                    if (osd?._hbox) osd._hbox.translation_y = 0;
                    else if (osd) osd.translation_y = 0;
                }
                this._origShowOsdWindow.call(Main.osdWindowManager, monitorIndex, icon, label, level, maxLevel);
            };
        }

        this._addWsId = this._kb.connect('changed::request-add-workspace', () => {
            try {
                if (global.workspace_manager) {
                    global.workspace_manager.append_new_workspace(false, global.get_current_time());
                    this._syncWorkspaces();
                }
            } catch (e) {
                console.warn(`Adaptive Dock: could not append workspace: ${e.message}`);
            }
        });

        // 7. System Event Signals
        this._focusId = global.display.connect('notify::focus-window', () => this._apply());
        this._wsActiveId = global.workspace_manager.connect('active-workspace-changed', () => {
            this._apply();
            this._syncWorkspaces();
        });
        this._wsCountId = global.workspace_manager.connect('notify::n-workspaces', () => this._syncWorkspaces());
        this._wsReorderId = global.workspace_manager.connect('workspaces-reordered', () => this._syncWorkspaces());
        this._winTrackId = this._tracker.connect('tracked-windows-changed', () => this._syncWorkspaces());
        this._wmNamesId = this._wm.connect('changed::workspace-names', () => this._syncWorkspaces());
        this._spaceBarSettingId = this._kb.connect('changed::integrate-space-bar', () => this._updateSpaceBarIntegration());
        this._monDefaultsId = this._kb.connect('changed::monitor-default-states', () => this._apply(true));
        // Bumped by the settings window after it edits rule files.
        this._rulesRevisionId = this._kb.connect('changed::rules-revision', () => {
            this._loadAppStates();
            this._loadMonitorAppStates();
            this._apply(true);
        });

        // Per-screen re-checks: a window moving to another screen, or the stacking
        // order changing on a screen that does not hold focus.
        this._winEnteredMonId = global.display.connect('window-entered-monitor', () => this._scheduleApply());
        this._winLeftMonId = global.display.connect('window-left-monitor', () => this._scheduleApply());
        this._restackedId = global.display.connect('restacked', () => this._scheduleApply());
        if (this._mutterSettings) {
            this._wsOnlyPrimaryId = this._mutterSettings.connect('changed::workspaces-only-on-primary', () => this._apply(true));
        }
        if (Main.extensionManager) {
            this._extStateId = Main.extensionManager.connect('extension-state-changed', (_m, ext) => {
                if (ext?.uuid === 'dash-to-dock@micxgx.gmail.com' || ext?.uuid === 'ubuntu-dock@ubuntu.com') {
                    this._dockBridge?.load(() => this._apply(true));
                    this._scheduleDockRebuildApply();
                }
            });
        }
        this._dockBridge.load(() => this._apply(true));

        // Usage log for the suggestions (off unless the person turns it on).
        // Old days are removed even while it is off.
        this._usage = null;
        this._usageSettingId = this._kb.connect('changed::usage-logging', () => this._updateUsageLog());
        this._usageClearedId = this._kb.connect('changed::usage-cleared', () => {
            this._usage?.discard();
            this._recordFocus();
        });
        try {
            Usage.prune(GLib.get_user_state_dir(), Math.floor(Date.now() / 1000));
        } catch (e) {
            console.warn(`Adaptive Dock: could not remove old usage days: ${e.message}`);
        }
        this._updateUsageLog();

        // Perform first-run migration to initialize primary monitor rules if needed
        this._checkAndMigrate();

        this._syncWorkspaces();
        this._updateSpaceBarIntegration();
        this._apply(true);
    }

    disable() {
        // Also runs when the screen locks: ends the focused app's time.
        this._usage?.destroy();
        this._usage = null;
        this._noteScreensSeen(this._connectedNames);
        this._cleanSpaceBarIntegration();

        if (this._origShowOsdWindow && Main.osdWindowManager) {
            Main.osdWindowManager._showOsdWindow = this._origShowOsdWindow;
            this._origShowOsdWindow = null;
        }

        if (this._monitorsChangedId && Main.layoutManager) {
            try {
                Main.layoutManager.disconnect(this._monitorsChangedId);
            } catch (_e) {}
            this._monitorsChangedId = null;
        }

        // Per-screen additions (experiment 07)
        for (const id of [this._winEnteredMonId, this._winLeftMonId, this._restackedId]) {
            if (id) {
                try {
                    global.display.disconnect(id);
                } catch (_e) {}
            }
        }
        this._winEnteredMonId = this._winLeftMonId = this._restackedId = null;
        if (this._wsOnlyPrimaryId && this._mutterSettings) this._mutterSettings.disconnect(this._wsOnlyPrimaryId);
        this._wsOnlyPrimaryId = null;
        this._mutterSettings = null;
        if (this._extStateId && Main.extensionManager) {
            try {
                Main.extensionManager.disconnect(this._extStateId);
            } catch (_e) {}
        }
        this._extStateId = null;
        for (const key of ['_monitorRetryId', '_applyIdleId', '_dockRebuildId']) {
            if (this[key]) {
                GLib.source_remove(this[key]);
                this[key] = null;
            }
        }
        this._dockBridge?.destroy();
        this._dockBridge = null;
        this._hwConnectorToKey?.clear();
        this._hwConnectorToKey = null;
        this._monitorsResolved = false;

        if (this._kb) {
            Main.wm.removeKeybinding('toggle-dock');
            Main.wm.removeKeybinding('toggle-workspace-dock');
            if (this._edgeRevealId) this._kb.disconnect(this._edgeRevealId);
            if (this._defaultWsStateId) this._kb.disconnect(this._defaultWsStateId);
            if (this._isolationSettingId) this._kb.disconnect(this._isolationSettingId);
            if (this._spaceBarSettingId) this._kb.disconnect(this._spaceBarSettingId);
            if (this._addWsId) this._kb.disconnect(this._addWsId);
            if (this._monDefaultsId) this._kb.disconnect(this._monDefaultsId);
            this._monDefaultsId = null;
            if (this._rulesRevisionId) this._kb.disconnect(this._rulesRevisionId);
            this._rulesRevisionId = null;
            if (this._usageSettingId) this._kb.disconnect(this._usageSettingId);
            if (this._usageClearedId) this._kb.disconnect(this._usageClearedId);
            this._usageSettingId = this._usageClearedId = null;
            this._kb = null;
        }
        if (this._focusId) global.display.disconnect(this._focusId);
        if (this._wsActiveId) global.workspace_manager.disconnect(this._wsActiveId);
        if (this._wsCountId) global.workspace_manager.disconnect(this._wsCountId);
        if (this._wsReorderId) global.workspace_manager.disconnect(this._wsReorderId);
        if (this._winTrackId) this._tracker?.disconnect(this._winTrackId);
        if (this._wmNamesId) this._wm?.disconnect(this._wmNamesId);
        if (this._monId) this._monitor?.disconnect(this._monId);
        this._monitor?.cancel();
        if (this._perMonitorMonId) this._perMonitorFileMonitor?.disconnect(this._perMonitorMonId);
        this._perMonitorFileMonitor?.cancel();

        if (this._windowSignals) {
            for (const { win, id } of this._windowSignals.values()) {
                try {
                    win.disconnect(id);
                } catch (_e) {}
            }
            this._windowSignals.clear();
        }

        this._sessionAppStates?.clear();
        this._sessionWindowStates?.clear();
        this._sessionWorkspaceStates?.clear();

        this._perMonitorSessionAppStates?.clear();
        this._perMonitorSessionWindowStates?.clear();
        this._perMonitorSessionWorkspaceStates?.clear();
        this._perMonitorLastShowState?.clear();
        this._connectorToIndex?.clear();
        this._indexToConnector?.clear();
        this._activeConnectors?.clear();

        if (this._deferTimeoutId) {
            GLib.source_remove(this._deferTimeoutId);
            this._deferTimeoutId = null;
        }
        this._lastWasBypassed = false;
        this._lastNonBypassedShowState = null;

        if (Main.osdWindowManager?._osdWindows) {
            for (const osd of Main.osdWindowManager._osdWindows) {
                if (osd?._adaptiveDockResetId) {
                    try {
                        osd.disconnect(osd._adaptiveDockResetId);
                    } catch (_e) {}
                    osd._adaptiveDockResetId = null;
                }
                if (osd?._hbox) osd._hbox.translation_y = 0;
                if (osd) osd.translation_y = 0;
            }
        }

        this._focusId = this._wsActiveId = this._wsCountId = this._wsReorderId = null;
        this._winTrackId = this._wmNamesId = this._monId = this._monitor = this._perMonitorMonId = this._perMonitorFileMonitor = this._edgeRevealId = null;
        this._settings = this._wm = this._tracker = this._appStates = this._monitorAppStates = null;
        this._sessionAppStates = this._sessionWindowStates = this._sessionWorkspaceStates = this._windowSignals = null;
        this._perMonitorSessionAppStates = this._perMonitorSessionWindowStates = this._perMonitorSessionWorkspaceStates = this._perMonitorLastShowState = null;
        this._connectorToIndex = this._indexToConnector = this._activeConnectors = this._primaryConnector = null;
        this._lastKey = null;
    }

    _getDockSettings() {
        const src = Gio.SettingsSchemaSource.get_default();
        for (const id of SCHEMAS) {
            if (src.lookup(id, true))
                return new Gio.Settings({schema_id: id});
        }
        const dirs = [
            GLib.build_filenamev([GLib.get_user_data_dir(), 'gnome-shell', 'extensions', 'dash-to-dock@micxgx.gmail.com', 'schemas']),
            GLib.build_filenamev([GLib.get_user_data_dir(), 'gnome-shell', 'extensions', 'ubuntu-dock@ubuntu.com', 'schemas']),
            '/usr/share/gnome-shell/extensions/dash-to-dock@micxgx.gmail.com/schemas',
            '/usr/share/gnome-shell/extensions/ubuntu-dock@ubuntu.com/schemas',
        ];
        for (const dir of dirs) {
            if (GLib.file_test(dir, GLib.FileTest.IS_DIR)) {
                try {
                    const custom = Gio.SettingsSchemaSource.new_from_directory(dir, src, false);
                    for (const id of SCHEMAS) {
                        const schema = custom.lookup(id, true);
                        if (schema) return new Gio.Settings({settings_schema: schema});
                    }
                } catch (_e) {}
            }
        }
        return null;
    }

    _readText(path) {
        try {
            const [ok, bytes] = Gio.File.new_for_path(path).load_contents(null);
            return ok ? new TextDecoder().decode(bytes).trim() : null;
        } catch (_e) {
            return null;
        }
    }

    _isIsolationEnabled() {
        return this._kb ? this._kb.get_boolean('per-monitor-isolation') : true;
    }

    // -------------------------------------------------------------
    // Multi-Monitor Hardware Tracking & Connector Cache
    // -------------------------------------------------------------

    _initMonitorTracking() {
        // Fill the cache from layoutManager right away, then ask Mutter asynchronously.
        // The old synchronous call could time out at login (seen 18 Dec 15:27:53) and
        // then rules were written under a fake "primary" folder.
        this._fallbackMonitorsCache();
        this._updateMonitorsCache((ok) => {
            if (ok) {
                this._checkAndMigrate();
                this._apply(true);
            } else {
                this._scheduleMonitorRetry();
            }
        });
        if (Main.layoutManager) {
            this._monitorsChangedId = Main.layoutManager.connect('monitors-changed', () => {
                this._onMonitorsChanged();
            });
        }
    }

    _scheduleMonitorRetry() {
        if (this._monitorRetryId || this._monitorRetryCount >= 10) return;
        this._monitorRetryCount++;
        this._monitorRetryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
            this._monitorRetryId = null;
            this._updateMonitorsCache((ok) => {
                if (ok) {
                    console.log(`Adaptive Dock: monitor names resolved after ${this._monitorRetryCount} retr${this._monitorRetryCount === 1 ? 'y' : 'ies'}`);
                    this._monitorRetryCount = 0;
                    this._checkAndMigrate();
                    this._apply(true);
                } else {
                    this._scheduleMonitorRetry();
                }
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    // Dash to Dock rebuilds its docks on monitor changes, sometimes after our
    // handler ran, so apply once more when that has settled.
    _scheduleDockRebuildApply() {
        if (this._dockRebuildId) GLib.source_remove(this._dockRebuildId);
        this._dockRebuildId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 700, () => {
            this._dockRebuildId = null;
            this._apply(true);
            return GLib.SOURCE_REMOVE;
        });
    }

    _scheduleApply() {
        if (this._applyIdleId) return;
        this._applyIdleId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
            this._applyIdleId = null;
            this._apply(false);
            return GLib.SOURCE_REMOVE;
        });
    }

    _hasScreens() {
        return (Main.layoutManager?.monitors?.length ?? 0) > 0;
    }

    // Remember when screens were last connected, for the settings window's list
    // of old screen records. names holds connector names and storage keys.
    _noteScreensSeen(names) {
        if (!this._kb || !names || names.size === 0) return;
        try {
            Records.markSeen(GLib.get_user_config_dir(), names,
                this._kb.get_string('monitor-default-states'), Math.floor(Date.now() / 1000));
        } catch (e) {
            console.warn(`Adaptive Dock: could not record connected screens: ${e.message}`);
        }
    }

    _onMonitorsChanged() {
        this._monitorRetryCount = 0;
        // Session overrides are no longer pruned on unplug: UScreen reconnects many
        // times in a row and the overrides should survive a short drop (exp 07, D4).
        this._updateMonitorsCache((ok) => {
            if (!ok) this._scheduleMonitorRetry();
            const n = Main.layoutManager?.monitors?.length || 1;
            this._dockBridge?.prune(n);
            this._apply(true);
            this._scheduleDockRebuildApply();
        });
    }

    _fallbackMonitorsCache() {
        if (!this._connectorToIndex) this._connectorToIndex = new Map();
        if (!this._indexToConnector) this._indexToConnector = new Map();
        if (!this._activeConnectors) this._activeConnectors = new Set();

        const nMonitors = Main.layoutManager?.monitors?.length || 1;
        const primaryIdx = Main.layoutManager?.primaryIndex ?? 0;
        // Keep names we already resolved for indices that still exist.
        if (this._monitorsResolved && this._indexToConnector.size === nMonitors) return;
        this._connectorToIndex.clear();
        this._indexToConnector.clear();
        this._activeConnectors.clear();
        for (let i = 0; i < nMonitors; i++) {
            const fallbackConn = (i === primaryIdx) ? (this._primaryConnector || 'primary') : `monitor-${i}`;
            this._connectorToIndex.set(fallbackConn, i);
            this._indexToConnector.set(i, fallbackConn);
            this._activeConnectors.add(fallbackConn);
        }
        if (!this._primaryConnector) {
            this._primaryConnector = this._indexToConnector.get(primaryIdx) || 'primary';
        }
    }

    // Returns false when there is no screen to name (headless, or every output
    // off); nothing is then resolved, migrated or saved.
    _parseDisplayConfig(logicalMonitors, monitors) {
        // Screens that were here until now count as seen until now.
        const names = Records.connectedNames(monitors, logicalMonitors);
        this._noteScreensSeen(new Set([...(this._connectedNames ?? []), ...names]));
        this._connectedNames = names;
        if (logicalMonitors.length === 0) {
            this._monitorsResolved = false;
            console.log('Adaptive Dock: no screens connected');
            return false;
        }

        const connToIdx = new Map();
        const idxToConn = new Map();
        const active = new Set();
        const keyMap = new Map();
        let primaryConn = null;

        const monitorManager = global.backend?.get_monitor_manager?.() ?? (Meta.MonitorManager ? Meta.MonitorManager.get() : null);

        for (let i = 0; i < logicalMonitors.length; i++) {
            const lm = logicalMonitors[i];
            const [x, y, _scale, _transform, isPrimary, specs] = lm;
            const hwConnector = specs?.[0]?.[0];
            const connector = hwConnector ? this._stableMonitorKey(specs[0], logicalMonitors) : null;
            if (connector) {
                keyMap.set(hwConnector, connector);
                active.add(connector);
                let idx = -1;
                if (monitorManager?.get_monitor_for_connector) {
                    try {
                        idx = monitorManager.get_monitor_for_connector(hwConnector);
                    } catch (_e) {}
                }
                if (idx < 0) {
                    // Fallback matching by screen geometry coordinates
                    if (Main.layoutManager?.monitors) {
                        for (let m = 0; m < Main.layoutManager.monitors.length; m++) {
                            const mon = Main.layoutManager.monitors[m];
                            if (mon.x === x && mon.y === y) {
                                idx = m;
                                break;
                            }
                        }
                    }
                }
                if (idx < 0) idx = i;

                connToIdx.set(connector, idx);
                idxToConn.set(idx, connector);
                if (isPrimary) primaryConn = connector;
            }
        }

        if (!primaryConn && Main.layoutManager?.primaryIndex !== undefined) {
            primaryConn = idxToConn.get(Main.layoutManager.primaryIndex) || 'eDP-1';
        }

        this._connectorToIndex = connToIdx;
        this._indexToConnector = idxToConn;
        this._activeConnectors = active;
        this._primaryConnector = primaryConn;
        this._hwConnectorToKey = keyMap;
        this._monitorsResolved = true;
        this._migrateConnectorKeys(keyMap);
        console.log(`Adaptive Dock: _updateMonitorsCache resolved primary=${primaryConn}, screens: ${[...keyMap].map(([c, k]) => (c === k ? c : `${c}=${k}`)).join(', ')}`);
        return true;
    }

    // Storage key for a screen; see monitorkey.js (shared with prefs.js).
    _stableMonitorKey(spec, logicalMonitors) {
        return stableMonitorKey(spec, logicalMonitors);
    }

    // One-way copy of rules saved under an old connector name to the stable key,
    // only when the stable key has nothing yet. Old entries are kept, so going back
    // to the previous version still finds them.
    _migrateConnectorKeys(keyMap) {
        try {
            let changed = false;
            this._loadMonitorAppStates();
            const doc = this._monitorAppStates;
            const seen = Records.loadSeen(GLib.get_user_config_dir());
            for (const [hw, key] of keyMap) {
                // Rules the user removed must not come back from the old name.
                if (hw === key || seen.screens[key]?.removedAt) continue;
                const old = doc.monitors?.[hw];
                if (old && Object.keys(old).length > 0 && !doc.monitors[key]) {
                    doc.monitors[key] = {...old};
                    changed = true;
                    console.log(`Adaptive Dock: copied app rules ${hw} -> ${key}`);
                }
                const oldDir = GLib.build_filenamev([WS_DIR, hw]);
                const newDir = GLib.build_filenamev([WS_DIR, key]);
                if (GLib.file_test(oldDir, GLib.FileTest.IS_DIR) && !GLib.file_test(newDir, GLib.FileTest.EXISTS)) {
                    const files = [];
                    const en = Gio.File.new_for_path(oldDir).enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
                    let info;
                    while ((info = en.next_file(null)) !== null) {
                        if (info.get_file_type() === Gio.FileType.REGULAR && info.get_name().endsWith('.state')) files.push(info.get_name());
                    }
                    if (files.length > 0) {
                        GLib.mkdir_with_parents(newDir, 0o755);
                        for (const name of files) {
                            const [ok, content] = GLib.file_get_contents(GLib.build_filenamev([oldDir, name]));
                            if (ok) GLib.file_set_contents(GLib.build_filenamev([newDir, name]), content);
                        }
                        console.log(`Adaptive Dock: copied workspace rules ${hw} -> ${key}`);
                    }
                }
            }
            if (changed) Store.saveMonitorDoc(GLib.get_user_config_dir(), doc);
        } catch (e) {
            console.warn(`Adaptive Dock: connector key migration failed: ${e.message}`);
        }
    }

    _updateMonitorsCache(callback = null) {
        try {
            const bus = Gio.bus_get_sync(Gio.BusType.SESSION, null);
            if (!callback) {
                const res = bus.call_sync(
                    'org.gnome.Mutter.DisplayConfig',
                    '/org/gnome/Mutter/DisplayConfig',
                    'org.gnome.Mutter.DisplayConfig',
                    'GetCurrentState',
                    null,
                    null,
                    Gio.DBusCallFlags.NONE,
                    1000,
                    null
                );
                const [_serial, monitors, logicalMonitors] = res.recursiveUnpack();
                this._parseDisplayConfig(logicalMonitors, monitors);
            } else {
                bus.call(
                    'org.gnome.Mutter.DisplayConfig',
                    '/org/gnome/Mutter/DisplayConfig',
                    'org.gnome.Mutter.DisplayConfig',
                    'GetCurrentState',
                    null,
                    null,
                    Gio.DBusCallFlags.NONE,
                    1000,
                    null,
                    (conn, res) => {
                        try {
                            const reply = conn.call_finish(res);
                            const [_serial, monitors, logicalMonitors] = reply.recursiveUnpack();
                            callback?.(this._parseDisplayConfig(logicalMonitors, monitors));
                        } catch (e) {
                            console.warn(`Adaptive Dock: async _updateMonitorsCache failed: ${e.message}`);
                            this._fallbackMonitorsCache();
                            callback?.(false);
                        }
                    }
                );
            }
        } catch (e) {
            console.warn(`Adaptive Dock: _updateMonitorsCache failed: ${e.message}`);
            this._fallbackMonitorsCache();
            if (callback) callback(false);
        }
    }

    /**
     * Resolves the monitor holding user focus, returning both hardware connector and index.
     * Guaranteed never to throw; implements a resilient fallback cascade.
     */
    getFocusedMonitor() {
        let index = -1;
        const win = this._getFocusAppWindow() || global.display.focus_window;
        if (win && !win.skip_taskbar && typeof win.get_monitor === 'function') {
            index = win.get_monitor();
        }

        // Fallback: Pointer / active screen monitor
        if (index === null || index === undefined || index < 0) {
            index = global.display.get_current_monitor();
        }

        const nMonitors = Main.layoutManager?.monitors?.length || 1;
        if (index < 0 || index >= nMonitors) {
            index = Main.layoutManager?.primaryIndex ?? 0;
            if (index < 0 || index >= nMonitors) index = 0;
        }

        let connector = this._indexToConnector?.get(index) || null;
        if (!connector) {
            if (index === Main.layoutManager?.primaryIndex && this._primaryConnector) {
                connector = this._primaryConnector;
            } else {
                connector = `monitor-${index}`;
            }
        }

        const isPrimary = (index === (Main.layoutManager?.primaryIndex ?? 0));
        return { index, connector, isPrimary };
    }

    // -------------------------------------------------------------
    // Migration & Persistence Operations
    // -------------------------------------------------------------

    _checkAndMigrate() {
        if (!this._isIsolationEnabled()) return;
        // Wait for real monitor names; migrating under a guessed name created the
        // stray "primary" folder on 18 Dec.
        if (!this._monitorsResolved) return;
        try {
            const primaryConn = this._primaryConnector || 'primary';
            console.log(`Adaptive Dock: _checkAndMigrate starting, primaryConn=${primaryConn}`);

            // 1. App states migration
            const perMonitorFile = Gio.File.new_for_path(MONITOR_APP_STATES);
            if (!perMonitorFile.query_exists(null)) {
                this._loadAppStates();
                const initialMonitors = {};
                if (this._appStates && Object.keys(this._appStates).length > 0) {
                    initialMonitors[primaryConn] = { ...this._appStates };
                }
                const doc = {
                    version: 1,
                    monitors: initialMonitors,
                };
                GLib.mkdir_with_parents(GLib.get_user_config_dir(), 0o755);
                GLib.file_set_contents(MONITOR_APP_STATES, JSON.stringify(doc, null, 2));
                this._monitorAppStates = doc;
                console.log(`Adaptive Dock: Migrated legacy app states to primary monitor (${primaryConn})`);
            } else {
                this._loadMonitorAppStates();
            }

            // 2. Workspace states migration
            const wsDir = Gio.File.new_for_path(WS_DIR);
            if (wsDir.query_exists(null)) {
                const targetDir = GLib.build_filenamev([WS_DIR, primaryConn]);
                GLib.mkdir_with_parents(targetDir, 0o755);

                const enumerator = wsDir.enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
                let info;
                while ((info = enumerator.next_file(null)) !== null) {
                    const name = info.get_name();
                    if (info.get_file_type() === Gio.FileType.REGULAR && name.endsWith('.state')) {
                        const oldPath = GLib.build_filenamev([WS_DIR, name]);
                        const newPath = GLib.build_filenamev([targetDir, name]);
                        if (!GLib.file_test(newPath, GLib.FileTest.EXISTS)) {
                            const [ok, content] = GLib.file_get_contents(oldPath);
                            if (ok) {
                                GLib.file_set_contents(newPath, content);
                            }
                        }
                    }
                }
                console.log(`Adaptive Dock: Migrated legacy workspace states to primary monitor (${primaryConn})`);
            }
        } catch (e) {
            console.warn(`Adaptive Dock: _checkAndMigrate error: ${e.message}`);
        }
    }

    _loadAppStates() {
        try {
            this._appStates = JSON.parse(this._readText(APP_STATES) ?? '{}') ?? {};
        } catch (_e) {
            this._appStates = {};
        }
    }

    _loadMonitorAppStates() {
        try {
            const text = this._readText(MONITOR_APP_STATES);
            this._monitorAppStates = JSON.parse(text ?? '{"version": 1, "monitors": {}}') ?? { version: 1, monitors: {} };
            if (!this._monitorAppStates.monitors) this._monitorAppStates.monitors = {};
        } catch (_e) {
            this._monitorAppStates = { version: 1, monitors: {} };
        }
    }

    _writeAppState(appId, state) {
        try {
            this._loadAppStates();
            const cur = { ...this._appStates };
            if (state === null) {
                delete cur[appId];
            } else {
                cur[appId] = state;
            }
            GLib.mkdir_with_parents(GLib.get_user_config_dir(), 0o755);
            GLib.file_set_contents(APP_STATES, JSON.stringify(cur, null, 2));
            this._appStates = cur;
        } catch (e) {
            console.warn(`Adaptive Dock: Failed to persist app state: ${e.message}`);
        }
    }

    _writeMonitorAppState(connector, appId, state) {
        if (!this._monitorsResolved) {
            console.warn(`Adaptive Dock: monitor names not resolved yet, not saving app rule for ${connector}`);
            return;
        }
        try {
            this._loadMonitorAppStates();
            const cur = { ...this._monitorAppStates };
            if (!cur.monitors) cur.monitors = {};
            if (!cur.monitors[connector]) cur.monitors[connector] = {};

            const monitorDict = { ...cur.monitors[connector] };
            if (state === null) {
                delete monitorDict[appId];
            } else {
                monitorDict[appId] = state;
            }
            cur.monitors[connector] = monitorDict;

            Store.saveMonitorDoc(GLib.get_user_config_dir(), cur);
            this._monitorAppStates = cur;
        } catch (e) {
            console.warn(`Adaptive Dock: Failed to persist per-monitor app state: ${e.message}`);
        }
    }

    _migrateWorkspaceStateFile(oldName, newName) {
        if (!oldName || !newName || oldName === newName) return;
        try {
            const oldSafe = oldName.replace(/[\/\0]/g, '-').trim();
            const newSafe = newName.replace(/[\/\0]/g, '-').trim();

            // Migrate in legacy root
            const oldPath = GLib.build_filenamev([WS_DIR, `${oldSafe}.state`]);
            const newPath = GLib.build_filenamev([WS_DIR, `${newSafe}.state`]);
            if (GLib.file_test(oldPath, GLib.FileTest.EXISTS)) {
                Gio.File.new_for_path(oldPath).move(Gio.File.new_for_path(newPath), Gio.FileCopyFlags.OVERWRITE, null, null);
            }

            // Migrate across all monitor connector subdirectories
            for (const conn of this._activeConnectors) {
                const oldMonPath = GLib.build_filenamev([WS_DIR, conn, `${oldSafe}.state`]);
                const newMonPath = GLib.build_filenamev([WS_DIR, conn, `${newSafe}.state`]);
                if (GLib.file_test(oldMonPath, GLib.FileTest.EXISTS)) {
                    Gio.File.new_for_path(oldMonPath).move(Gio.File.new_for_path(newMonPath), Gio.FileCopyFlags.OVERWRITE, null, null);
                }
            }
            console.log(`Adaptive Dock: Migrated workspace state files from "${oldName}" to "${newName}"`);
        } catch (e) {
            console.warn(`Adaptive Dock: Failed to migrate state file: ${e.message}`);
        }
    }

    _writeWorkspaceState(wsIndex, state) {
        try {
            const name = this._getWorkspaceName(wsIndex);
            const safe = (name || '').replace(/[\/\0]/g, '-').trim();
            GLib.mkdir_with_parents(WS_DIR, 0o755);
            const path = GLib.build_filenamev([WS_DIR, `${safe}.state`]);
            if (state === null) {
                try {
                    Gio.File.new_for_path(path).delete(null);
                } catch (_e) {}
            } else {
                GLib.file_set_contents(path, state);
            }
        } catch (e) {
            console.warn(`Adaptive Dock: Failed to persist workspace state: ${e.message}`);
        }
    }

    _readMonitorWorkspaceState(connector, wsIndex) {
        const name = this._getWorkspaceName(wsIndex);
        const safe = (name || '').replace(/[\/\0]/g, '-').trim();
        const perMonPath = GLib.build_filenamev([WS_DIR, connector, `${safe}.state`]);
        if (GLib.file_test(perMonPath, GLib.FileTest.EXISTS)) {
            return this._readText(perMonPath);
        }
        // Fall back to the legacy global file only for the main screen. Other
        // screens used to inherit it, which made the tablet copy the laptop's
        // workspace rule (exp 07, bug B3). They use their own default instead.
        if (connector !== this._primaryConnector) return null;
        return this._readText(GLib.build_filenamev([WS_DIR, `${safe}.state`]));
    }

    // Default when no app or workspace rule matches, per screen. Set with
    // gsettings key monitor-default-states, a JSON map like {"USC-UScreen":"hide"}.
    // Screens not in the map use default-workspace-state.
    _monitorDefaultShow(key) {
        const fallback = this._kb ? (this._kb.get_string('default-workspace-state') !== 'hide') : true;
        if (!this._kb) return fallback;
        try {
            const map = JSON.parse(this._kb.get_string('monitor-default-states') || '{}') || {};
            const v = map[key];
            if (v === 'hide') return false;
            if (v === 'show') return true;
        } catch (_e) {}
        return fallback;
    }

    _workspacesOnlyOnPrimary() {
        try {
            if (typeof Meta.prefs_get_workspaces_only_on_primary === 'function')
                return Meta.prefs_get_workspaces_only_on_primary();
        } catch (_e) {}
        try {
            return this._mutterSettings?.get_boolean('workspaces-only-on-primary') ?? false;
        } catch (_e) {
            return false;
        }
    }

    // When only the main screen switches workspaces, other screens have one set of
    // rules for all workspaces (index -1, named "All workspaces"). When both switch,
    // each screen has its own rule per workspace.
    _wsIndexForMonitor(monitorIndex, wsIndex) {
        const primary = Main.layoutManager?.primaryIndex ?? 0;
        if (monitorIndex !== primary && this._workspacesOnlyOnPrimary()) return -1;
        return wsIndex;
    }

    // Most recently used window on that screen in the active workspace
    // (windows shown on every workspace included). This is what that screen's
    // dock follows when focus is on another screen.
    _topWindowOnMonitor(monitorIndex) {
        let list = [];
        try {
            const ws = global.workspace_manager.get_active_workspace();
            list = global.display.get_tab_list(Meta.TabList.NORMAL, ws) || [];
        } catch (_e) {
            list = [];
        }
        for (const w of list) {
            if (!w || w.minimized || w.skip_taskbar) continue;
            if (w.get_monitor() !== monitorIndex) continue;
            const type = w.get_window_type?.();
            if (type === Meta.WindowType.DESKTOP || type === Meta.WindowType.DOCK) continue;
            if (this._getWindowIdentifiers(w).length === 0) continue;
            return w;
        }
        return null;
    }

    // Sets one screen's dock. Uses the per-screen bridge when Dash to Dock allows
    // it, otherwise the old global key (then only the focused screen counts).
    _setMonitorDockVisibility(monitorIndex, show, isFocused) {
        if (this._dockBridge?.available) {
            // Same rule as the global path: hiding works through autohide, so the
            // dock must not be fixed.
            if (this._hasKey('dock-fixed') && this._settings.get_boolean('dock-fixed') !== false)
                this._settings.set_boolean('dock-fixed', false);
            if (this._dockBridge.set(monitorIndex, show)) return true;
        }
        if (isFocused) this._setDockVisibility(show);
        return false;
    }

    _currentMonitorShow(key, monitorIndex) {
        const last = this._perMonitorLastShowState?.get(key);
        if (last !== undefined && last !== null) return last;
        const s = this._dockBridge?.available ? this._dockBridge.state(monitorIndex) : undefined;
        if (s !== undefined && s !== null) return s;
        return this._settings.get_boolean('intellihide');
    }

    _writeMonitorWorkspaceState(connector, wsIndex, state) {
        if (!this._monitorsResolved) {
            console.warn(`Adaptive Dock: monitor names not resolved yet, not saving workspace rule for ${connector}`);
            return;
        }
        try {
            const name = this._getWorkspaceName(wsIndex);
            const safe = (name || '').replace(/[\/\0]/g, '-').trim();
            const dir = GLib.build_filenamev([WS_DIR, connector]);
            GLib.mkdir_with_parents(dir, 0o755);
            const path = GLib.build_filenamev([dir, `${safe}.state`]);
            if (state === null) {
                try {
                    Gio.File.new_for_path(path).delete(null);
                } catch (_e) {}
            } else {
                GLib.file_set_contents(path, state);
            }
        } catch (e) {
            console.warn(`Adaptive Dock: Failed to persist per-monitor workspace state: ${e.message}`);
        }
    }

    _hasKey(key) {
        if (!this._settings) return false;
        try {
            return this._settings.get_value(key) !== null;
        } catch (_e) {
            return false;
        }
    }

    _setDockVisibility(show) {
        if (!this._settings) return;

        // 1. Intelligent autohide must be turned on at all times (dock-fixed = false)
        if (this._hasKey('dock-fixed') && this._settings.get_boolean('dock-fixed') !== false)
            this._settings.set_boolean('dock-fixed', false);

        // 2. Toggle Dodge windows (intellihide) to show and hide the dock
        if (this._hasKey('intellihide') && this._settings.get_boolean('intellihide') !== show)
            this._settings.set_boolean('intellihide', show);
    }

    _getWindowIdentifiers(win) {
        if (!win) return [];
        const ids = [];
        try {
            const app = this._tracker?.get_window_app(win);
            if (app) {
                const id = app.get_id();
                if (id) ids.push(id.replace(/\.desktop$/, ''));
            }
        } catch (_e) {}
        try {
            const cls = win.get_wm_class?.();
            if (cls) ids.push(cls.replace(/\.desktop$/, ''));
        } catch (_e) {}
        try {
            const inst = win.get_wm_class_instance?.();
            if (inst) ids.push(inst.replace(/\.desktop$/, ''));
        } catch (_e) {}
        try {
            const gtkId = win.get_gtk_application_id?.();
            if (gtkId) ids.push(gtkId.replace(/\.desktop$/, ''));
        } catch (_e) {}
        try {
            const sandboxed = win.get_sandboxed_app_id?.();
            if (sandboxed) ids.push(sandboxed.replace(/\.desktop$/, ''));
        } catch (_e) {}
        return [...new Set(ids.filter(id => id && id.toLowerCase() !== 'gjs'))];
    }

    _getFocusAppWindow() {
        const win = global.display.focus_window;
        if (!win) return null;

        // Skip background desktop windows, overlays, and taskbar-skipping helpers (e.g. DING desktop icons)
        if (win.skip_taskbar) return null;

        const type = win.get_window_type ? win.get_window_type() : null;
        if (type !== null && (
            type === Meta.WindowType.DESKTOP ||
            type === Meta.WindowType.DOCK
        )) {
            return null;
        }

        const ids = this._getWindowIdentifiers(win);
        if (ids.length === 0) return null;

        return win;
    }

    _resolveAppState(ids) {
        return Store.resolveApp(this._appStates, ids);
    }

    _resolveMonitorAppState(connector, ids) {
        return Store.resolveApp(this._monitorAppStates?.monitors?.[connector] || {}, ids);
    }

    _appState(appId) {
        if (!appId) return 'none';
        return this._resolveAppState([appId]);
    }

    _getWorkspaceName(wsIndex) {
        if (wsIndex === -1) return 'All workspaces';
        if (!this._wm) return `Workspace ${wsIndex + 1}`;
        const names = this._wm.get_strv('workspace-names') || [];
        return names[wsIndex] || `Workspace ${wsIndex + 1}`;
    }

    _workspaceState(wsIndex) {
        const name = Store.sanitizeWsName(this._getWorkspaceName(wsIndex));
        return this._readText(GLib.build_filenamev([WS_DIR, `${name}.state`]));
    }

    _getDockGeometry(monitorIndex = -1) {
        let position = 'BOTTOM';
        let height = 0;
        let isBottom = false;

        // 1. Query Dash to Dock / Ubuntu Dock GSettings
        if (this._settings) {
            try {
                position = this._settings.get_string('dock-position');
            } catch (_e) {
                try {
                    const enumVal = this._settings.get_enum('dock-position');
                    if (enumVal === 0) position = 'TOP';
                    else if (enumVal === 1) position = 'RIGHT';
                    else if (enumVal === 2) position = 'BOTTOM';
                    else if (enumVal === 3) position = 'LEFT';
                } catch (_e2) {}
            }
        }

        isBottom = (position === 'BOTTOM');

        // 2. Query live Clutter actor if dock is on BOTTOM
        if (isBottom && Main.layoutManager?._trackedActors) {
            for (const item of Main.layoutManager._trackedActors) {
                const actor = item.actor;
                if (!actor) continue;
                const name = actor.name || (actor.get_name ? actor.get_name() : '');
                if (name === 'dashtodockContainer') {
                    if (monitorIndex !== -1 && actor.monitorIndex !== undefined && actor.monitorIndex !== monitorIndex) {
                        continue;
                    }
                    const box = actor._box || actor.get_first_child()?.get_first_child();
                    if (box && typeof box.get_height === 'function') {
                        height = Math.round(box.get_height());
                    } else if (actor.height > 0) {
                        height = Math.round(actor.height);
                    }
                    if (height > 0) break;
                }
            }
        }

        // 3. Fallback calculation if live actor not resolved yet
        if (isBottom && height === 0 && this._settings) {
            try {
                const iconSize = this._settings.get_int('dash-max-icon-size') || 48;
                height = iconSize + 20;
            } catch (_e) {
                height = 68;
            }
        }

        // 4. Compute recommended clearance offset
        let recommendedOffset = 0;
        if (isBottom && height > 0) {
            const nativeMargin = 60; // Standard GNOME Shell 4em margin-bottom
            const gap = 12; // Visual gap between dock top and OSD pill bottom
            recommendedOffset = Math.max(0, (height + gap) - nativeMargin);
        }

        return {
            position,
            height,
            isBottom,
            recommendedOffset,
        };
    }

    _getAppIcon(show) {
        const style = this._kb ? this._kb.get_string('osd-app-icon-style') : 'eye';
        if (style === 'window') {
            return show ? 'focus-windows-symbolic' : 'window-minimize-symbolic';
        }
        // Default: 'eye'
        return show ? 'view-reveal-symbolic' : 'view-conceal-symbolic';
    }

    _getWorkspaceIcon() {
        const style = this._kb ? this._kb.get_string('osd-workspace-icon-style') : 'display';
        if (style === 'grid') return 'view-grid-symbolic';
        if (style === 'multitasking') return 'preferences-desktop-multitasking-symbolic';
        // Default: 'display'
        return 'video-display-symbolic';
    }

    /**
     * Shows on-screen display notification scoped to a specific monitor index,
     * or globally if targetMonitorIndex is -1 or isolation is disabled.
     */
    _showOsd(iconName, label, targetMonitorIndex = -1) {
        try {
            const isIsolated = this._isIsolationEnabled();
            const monitorIndex = isIsolated ? targetMonitorIndex : -1;
            const geom = this._getDockGeometry(monitorIndex);
            const extraOffset = this._kb ? this._kb.get_int('notification-vertical-offset') : 0;
            const lift = (this._kb?.get_boolean('auto-elevate-dock') ?? true) ? geom.recommendedOffset : 0;
            const offset = Math.max(0, lift + extraOffset);

            // Apply ephemeral elevation strictly to the relevant OSD windows
            if (Main.osdWindowManager?._osdWindows) {
                const targetWindows = (monitorIndex !== -1 && Main.osdWindowManager._osdWindows[monitorIndex])
                    ? [Main.osdWindowManager._osdWindows[monitorIndex]]
                    : Main.osdWindowManager._osdWindows;

                for (const osd of targetWindows) {
                    if (!osd) continue;

                    if (osd._hbox) osd._hbox.translation_y = -offset;
                    else osd.translation_y = -offset;

                    // Automatically restore translation_y = 0 when notification hides
                    if (!osd._adaptiveDockResetId) {
                        osd._adaptiveDockResetId = osd.connect('notify::visible', () => {
                            if (!osd.visible) {
                                if (osd._hbox) osd._hbox.translation_y = 0;
                                else osd.translation_y = 0;
                                if (osd._adaptiveDockResetId) {
                                    try {
                                        osd.disconnect(osd._adaptiveDockResetId);
                                    } catch (_e) {}
                                    osd._adaptiveDockResetId = null;
                                }
                            }
                        });
                    }
                }
            }

            let icon = null;
            if (iconName) {
                try {
                    icon = Gio.Icon.new_for_string(iconName);
                } catch (_e) {
                    try {
                        icon = new Gio.ThemedIcon({name: iconName});
                    } catch (_e2) {}
                }
            }
            if (!icon) {
                icon = Gio.Icon.new_for_string('user-desktop-symbolic');
            }

            // Route OSD: scoped monitor vs global broadcast
            if (monitorIndex !== -1) {
                if (typeof Main.osdWindowManager?.show === 'function') {
                    Main.osdWindowManager.show(monitorIndex, icon, label, null, null);
                }
            } else {
                if (typeof Main.osdWindowManager?.showAll === 'function') {
                    Main.osdWindowManager.showAll(icon, label, null, null);
                } else if (typeof Main.osdWindowManager?.show === 'function') {
                    Main.osdWindowManager.show(-1, icon, label, null, null);
                } else {
                    console.warn('Adaptive Dock: No supported OSD display method found on Main.osdWindowManager');
                }
            }
        } catch (e) {
            console.warn(`Adaptive Dock: OSD display failed: ${e.message}`);
        }
    }

    _syncWorkspaces() {
        if (!this._kb || !global.workspace_manager) return;

        const wm = global.workspace_manager;
        const n = wm.get_n_workspaces();
        let maxUsedIndex = -1;

        for (let i = 0; i < n; i++) {
            const ws = wm.get_workspace_by_index(i);
            if (!ws) continue;
            const windows = ws.list_windows().filter(w => !w.is_on_all_workspaces() && !w.skip_taskbar);
            if (windows.length > 0) {
                maxUsedIndex = i;
            }
        }

        // Keep at least 4 workspaces, and at least 1 more than current number of workspaces in use
        const targetCount = Math.max(4, maxUsedIndex + 2, n);
        const names = this._wm.get_strv('workspace-names');
        const wsList = [];

        // Check if any workspace was renamed externally; if so, migrate state files
        if (this._lastKnownWmNames) {
            for (let i = 0; i < Math.min(names.length, this._lastKnownWmNames.length); i++) {
                const oldName = this._lastKnownWmNames[i];
                const newName = names[i];
                if (oldName && newName && oldName !== newName) {
                    this._migrateWorkspaceStateFile(oldName, newName);
                }
            }
        }
        this._lastKnownWmNames = [...names];

        for (let i = 0; i < targetCount; i++) {
            wsList.push(names[i] || `Workspace ${i + 1}`);
        }

        const currentList = this._kb.get_strv('workspace-list');
        if (JSON.stringify(currentList) !== JSON.stringify(wsList)) {
            this._kb.set_strv('workspace-list', wsList);
        }
    }

    _isPerWindow(appId) {
        if (!appId || !this._kb) return false;
        const perWindowApps = this._kb.get_strv('per-window-apps') || [];
        if (perWindowApps.includes(appId)) return true;

        const perAppApps = this._kb.get_strv('per-app-apps') || [];
        if (perAppApps.includes(appId)) return false;

        return this._kb.get_boolean('remember-per-window');
    }

    _toggleApp() {
        if (!this._settings || !this._hasScreens()) return;
        if (this._deferTimeoutId) {
            GLib.source_remove(this._deferTimeoutId);
            this._deferTimeoutId = null;
        }

        const isIsolated = this._isIsolationEnabled();
        const focused = this.getFocusedMonitor();
        const connector = focused.connector;
        const targetMonIndex = focused.index;

        const win = this._getFocusAppWindow();
        if (!win) {
            this._toggleWorkspace();
            return;
        }

        const ids = this._getWindowIdentifiers(win);
        const appId = ids[0] || null;
        const appRule = isIsolated
            ? this._resolveMonitorAppState(connector, ids)
            : this._resolveAppState(ids);

        // If currently focused window belongs to a bypassed app, do not record session override for it
        if (appRule === 'bypass') return;

        // Per screen: read and flip this screen's own state, not the global key (exp 07).
        const currentShow = isIsolated
            ? this._currentMonitorShow(connector, targetMonIndex)
            : this._settings.get_boolean('intellihide');
        const nextShow = !currentShow;
        console.log(`Adaptive Dock: _toggleApp() invoked on [${connector}:${targetMonIndex}]! currentShow=${currentShow} -> nextShow=${nextShow}`);
        if (isIsolated) this._setMonitorDockVisibility(targetMonIndex, nextShow, true);
        else this._setDockVisibility(nextShow);
        this._lastNonBypassedShowState = nextShow;
        if (isIsolated) {
            this._perMonitorLastShowState.set(connector, nextShow);
        }

        let appName = 'Active Window';
        try {
            const app = this._tracker?.get_window_app(win);
            if (app) appName = app.get_name();
            else if (win?.title) appName = win.title;
        } catch (_e) {}

        const rememberSession = this._kb ? this._kb.get_boolean('remember-session-state') : true;
        const persistAppShortcuts = this._kb ? this._kb.get_boolean('persist-app-shortcut-state') : false;

        let savedAsRule = false;
        if (rememberSession && appId) {
            const perWindow = this._isPerWindow(appId);
            savedAsRule = persistAppShortcuts && !perWindow;
            if (isIsolated) {
                if (!this._perMonitorSessionWindowStates.has(connector)) {
                    this._perMonitorSessionWindowStates.set(connector, new Map());
                }
                if (!this._perMonitorSessionAppStates.has(connector)) {
                    this._perMonitorSessionAppStates.set(connector, new Map());
                }
                const sessWinMap = this._perMonitorSessionWindowStates.get(connector);
                const sessAppMap = this._perMonitorSessionAppStates.get(connector);

                if (perWindow) {
                    const winId = win.get_id();
                    sessWinMap.set(winId, nextShow ? 'show' : 'hide');
                    if (!this._windowSignals.has(winId)) {
                        const id = win.connect('unmanaged', () => {
                            sessWinMap.delete(winId);
                            this._windowSignals.delete(winId);
                        });
                        this._windowSignals.set(winId, { win, id });
                    }
                } else {
                    for (const id of ids) {
                        sessAppMap.set(id, nextShow ? 'show' : 'hide');
                    }
                    if (persistAppShortcuts) {
                        this._writeMonitorAppState(connector, appId, nextShow ? 'show' : 'hide');
                    }
                }
            } else {
                if (perWindow) {
                    const winId = win.get_id();
                    this._sessionWindowStates.set(winId, nextShow ? 'show' : 'hide');
                    if (!this._windowSignals.has(winId)) {
                        const id = win.connect('unmanaged', () => {
                            this._sessionWindowStates.delete(winId);
                            this._windowSignals.delete(winId);
                        });
                        this._windowSignals.set(winId, { win, id });
                    }
                } else {
                    for (const id of ids) {
                        this._sessionAppStates.set(id, nextShow ? 'show' : 'hide');
                    }
                    if (persistAppShortcuts) {
                        this._writeAppState(appId, nextShow ? 'show' : 'hide');
                    }
                }
            }
        }

        // A press that also saved the rule is logged under that rule, so the
        // suggestions never offer what the shortcut already did.
        if (this._usage && (!isIsolated || this._monitorsResolved)) {
            const ruleNow = savedAsRule ? (nextShow ? 'show' : 'hide') : appRule;
            this._usage.toggle(ids, isIsolated ? connector : ALL_SCREENS, nextShow, ruleNow);
        }

        const shouldNotify = this._kb ? this._kb.get_boolean('notify-on-app-toggle') : true;
        if (shouldNotify) {
            const statusText = nextShow ? 'Shown' : 'Hidden';
            const icon = this._getAppIcon(nextShow);
            this._showOsd(icon, `${appName}: Dock ${statusText}`, targetMonIndex);
        }
    }

    _toggleWorkspace() {
        if (!this._settings || !global.workspace_manager || !this._hasScreens()) return;
        if (this._deferTimeoutId) {
            GLib.source_remove(this._deferTimeoutId);
            this._deferTimeoutId = null;
        }

        const isIsolated = this._isIsolationEnabled();
        const focused = this.getFocusedMonitor();
        const connector = focused.connector;
        const targetMonIndex = focused.index;

        const activeWsIndex = global.workspace_manager.get_active_workspace_index();
        // When only the main screen switches workspaces, a toggle on another screen
        // applies to all workspaces of that screen (index -1).
        const wsIndex = isIsolated ? this._wsIndexForMonitor(targetMonIndex, activeWsIndex) : activeWsIndex;
        const wsName = this._getWorkspaceName(wsIndex);

        let currentWsState = true;
        const defaultWsShow = this._kb ? (this._kb.get_string('default-workspace-state') !== 'hide') : true;

        if (isIsolated) {
            if (!this._perMonitorSessionWorkspaceStates.has(connector)) {
                this._perMonitorSessionWorkspaceStates.set(connector, new Map());
            }
            const sessWsMap = this._perMonitorSessionWorkspaceStates.get(connector);
            if (sessWsMap.has(wsIndex)) {
                currentWsState = sessWsMap.get(wsIndex) === 'show';
            } else {
                const wsDiskState = this._readMonitorWorkspaceState(connector, wsIndex);
                if (wsDiskState === 'false' || wsDiskState === 'hide') currentWsState = false;
                else if (wsDiskState === 'true' || wsDiskState === 'show') currentWsState = true;
                else currentWsState = this._monitorDefaultShow(connector);
            }
        } else {
            if (this._sessionWorkspaceStates.has(wsIndex)) {
                currentWsState = this._sessionWorkspaceStates.get(wsIndex) === 'show';
            } else {
                const wsDiskState = this._workspaceState(wsIndex);
                if (wsDiskState === 'false' || wsDiskState === 'hide') currentWsState = false;
                else if (wsDiskState === 'true' || wsDiskState === 'show') currentWsState = true;
                else currentWsState = defaultWsShow;
            }
        }

        const nextShow = !currentWsState;
        const persistWsShortcuts = this._kb ? this._kb.get_boolean('persist-workspace-shortcut-state') : false;

        if (isIsolated) {
            this._perMonitorSessionWorkspaceStates.get(connector).set(wsIndex, nextShow ? 'show' : 'hide');
            if (persistWsShortcuts) {
                this._writeMonitorWorkspaceState(connector, wsIndex, nextShow ? 'show' : 'hide');
            }
        } else {
            this._sessionWorkspaceStates.set(wsIndex, nextShow ? 'show' : 'hide');
            if (persistWsShortcuts) {
                this._writeWorkspaceState(wsIndex, nextShow ? 'show' : 'hide');
            }
        }
        console.log(`Adaptive Dock: _toggleWorkspace() invoked on [${connector}:${targetMonIndex}] for ${wsName}! currentWsState=${currentWsState} -> nextShow=${nextShow}`);

        const win = this._getFocusAppWindow();
        const ids = this._getWindowIdentifiers(win);
        const appId = ids[0] || null;
        const winId = win ? win.get_id() : null;
        const appRule = isIsolated
            ? this._resolveMonitorAppState(connector, ids)
            : this._resolveAppState(ids);

        // When toggling workspace baseline, clear any conflicting temporary in-memory session override on the active app/window
        if (isIsolated) {
            const sessWinMap = this._perMonitorSessionWindowStates.get(connector);
            const sessAppMap = this._perMonitorSessionAppStates.get(connector);
            if (winId && sessWinMap?.has(winId)) sessWinMap.delete(winId);
            if (sessAppMap) {
                for (const id of ids) sessAppMap.delete(id);
            }
        } else {
            if (winId && this._sessionWindowStates.has(winId)) {
                this._sessionWindowStates.delete(winId);
            }
            for (const id of ids) {
                this._sessionAppStates.delete(id);
            }
        }

        const hasExplicitPersistentRule = appRule === 'show' || appRule === 'hide';

        // If the active window relies on the workspace baseline (or no app window is focused),
        // update dock visibility immediately
        if (!hasExplicitPersistentRule && appRule !== 'bypass') {
            if (isIsolated) this._setMonitorDockVisibility(targetMonIndex, nextShow, true);
            else this._setDockVisibility(nextShow);
            this._lastNonBypassedShowState = nextShow;
            if (isIsolated) {
                this._perMonitorLastShowState.set(connector, nextShow);
            }
        }
        this._recordFocus();

        const shouldNotify = this._kb ? this._kb.get_boolean('notify-on-workspace-toggle') : true;
        if (shouldNotify) {
            const wsIcon = this._getWorkspaceIcon();
            if (hasExplicitPersistentRule) {
                const appStateText = appRule === 'show' ? 'Always Shown' : 'Always Hidden';
                this._showOsd(wsIcon, `${wsName}: Dock ${nextShow ? 'Shown' : 'Hidden'} (App: ${appStateText})`, targetMonIndex);
            } else if (appRule === 'bypass') {
                this._showOsd(wsIcon, `${wsName}: Dock ${nextShow ? 'Shown' : 'Hidden'} (App: Bypass)`, targetMonIndex);
            } else {
                const statusText = nextShow ? 'Shown' : 'Hidden';
                this._showOsd(wsIcon, `${wsName}: Dock ${statusText}`, targetMonIndex);
            }
        }
    }

    _updateUsageLog() {
        if (this._kb.get_boolean('usage-logging')) {
            this._usage ??= new Usage.UsageLog(GLib.get_user_state_dir());
            this._recordFocus();
        } else {
            this._usage?.destroy();
            this._usage = null;
        }
    }

    // Tell the usage log what has focus now. It must never disturb the dock.
    _recordFocus() {
        if (!this._usage) return;
        try {
            const win = this._hasScreens() ? this._getFocusAppWindow() : null;
            const ids = this._getWindowIdentifiers(win);
            if (!win) {
                this._usage.end();
            } else if (!this._isIsolationEnabled()) {
                this._usage.focus(ids, ALL_SCREENS, this._settings.get_boolean('intellihide'), this._resolveAppState(ids));
            } else if (this._monitorsResolved && win.get_monitor() >= 0) {
                const index = win.get_monitor();
                const screen = this._monitorKeyForIndex(index);
                this._usage.focus(ids, screen, this._currentMonitorShow(screen, index),
                    this._resolveMonitorAppState(screen, ids));
            }
        } catch (e) {
            console.warn(`Adaptive Dock: could not record usage: ${e.message}`);
        }
    }

    _apply(force = false) {
        this._applyDocks(force);
        // While a deferred check is pending, focus is only passing through.
        if (!this._deferTimeoutId) this._recordFocus();
    }

    _applyDocks(force) {
        if (!this._settings) return;

        // Cancel any pending deferred fallback
        if (this._deferTimeoutId) {
            GLib.source_remove(this._deferTimeoutId);
            this._deferTimeoutId = null;
        }

        if (!this._hasScreens()) return;

        const win = this._getFocusAppWindow();

        // If no window is focused and this is not a force-evaluation,
        // defer by 300ms to allow hotkey launchers, popup windows (like Win11Clip),
        // or window switches to complete before resetting to workspace defaults.
        if (!win && !force) {
            this._deferTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
                this._deferTimeoutId = null;
                this._apply(true);
                return GLib.SOURCE_REMOVE;
            });
            return;
        }

        const isIsolated = this._isIsolationEnabled();
        const wsIndex = global.workspace_manager.get_active_workspace_index();
        const ids = this._getWindowIdentifiers(win);
        const appId = ids[0] || null;
        const winId = win ? win.get_id() : null;

        // -------------------------------------------------------------
        // LEGACY GLOBAL EXECUTION PATH (per-monitor-isolation: false)
        // -------------------------------------------------------------
        if (!isIsolated) {
            const key = `${wsIndex}:${winId ?? appId}`;
            if (!force && key === this._lastKey) return;
            this._lastKey = key;

            // 1. Bypass check
            const appRule = this._resolveAppState(ids);
            if (win && appRule === 'bypass') {
                this._lastWasBypassed = true;
                if (this._lastNonBypassedShowState !== null) {
                    this._setDockVisibility(this._lastNonBypassedShowState);
                }
                return;
            }
            this._lastWasBypassed = false;

            // 2. Determine target dock visibility
            let show = true;
            let sessionHandled = false;
            const rememberSession = this._kb ? this._kb.get_boolean('remember-session-state') : true;
            const perWindow = this._isPerWindow(appId);

            if (rememberSession && win && appId) {
                if (perWindow && this._sessionWindowStates.has(winId)) {
                    show = this._sessionWindowStates.get(winId) === 'show';
                    sessionHandled = true;
                } else if (!perWindow) {
                    for (const id of ids) {
                        if (this._sessionAppStates.has(id)) {
                            show = this._sessionAppStates.get(id) === 'show';
                            sessionHandled = true;
                            break;
                        }
                    }
                }
            }

            if (!sessionHandled) {
                if (appRule === 'hide') {
                    show = false;
                } else if (appRule === 'show') {
                    show = true;
                } else {
                    if (this._sessionWorkspaceStates.has(wsIndex)) {
                        show = this._sessionWorkspaceStates.get(wsIndex) === 'show';
                    } else {
                        const wsState = this._workspaceState(wsIndex);
                        const defaultWsShow = this._kb ? (this._kb.get_string('default-workspace-state') !== 'hide') : true;

                        if (wsState === 'false' || wsState === 'hide') {
                            show = false;
                        } else if (wsState === 'true' || wsState === 'show') {
                            show = true;
                        } else {
                            const currentWs = global.workspace_manager.get_active_workspace();
                            const wsWindows = currentWs ? currentWs.list_windows().filter(w => !w.is_on_all_workspaces() && !w.skip_taskbar) : [];
                            if (!win && wsWindows.length > 0 && this._lastNonBypassedShowState !== null) {
                                show = this._lastNonBypassedShowState;
                            } else {
                                show = defaultWsShow;
                            }
                        }
                    }
                }
            }

            this._setDockVisibility(show);
            this._lastNonBypassedShowState = show;
            this._updateSpaceBarMenuItemLabel();
            return;
        }

        // -------------------------------------------------------------
        // PER-MONITOR ISOLATED EXECUTION PATH (per-monitor-isolation: true)
        // Every screen is decided on its own (exp 07). The focused screen follows
        // the focused window; other screens follow their own top window.
        // -------------------------------------------------------------
        const nMonitors = Main.layoutManager.monitors.length;
        const focused = this.getFocusedMonitor();
        const focusIdx = (win && typeof win.get_monitor === 'function') ? win.get_monitor() : -1;
        const plan = [];
        // The focused screen counts too: without the per-screen bridge it alone
        // decides the one dock setting, and focus can move between two windows
        // that are already on top of their screens.
        const keyParts = [`${wsIndex}`, `${this._workspacesOnlyOnPrimary() ? 'p' : 'a'}`, `f${focused.index}`];
        for (let i = 0; i < nMonitors; i++) {
            const key = this._monitorKeyForIndex(i);
            const mwin = (win && focusIdx === i) ? win : this._topWindowOnMonitor(i);
            keyParts.push(`${i}=${key}:${mwin ? mwin.get_id() : '-'}`);
            plan.push({index: i, key, win: mwin});
        }
        const fullKey = keyParts.join('|');
        if (!force && fullKey === this._lastKey) return;
        this._lastKey = fullKey;

        let anyBypass = false;
        for (const p of plan) {
            const isFocused = p.index === focused.index;
            const res = this._decideMonitor(p.index, p.key, p.win, wsIndex);
            if (res.bypass) {
                if (isFocused) anyBypass = true;
                if (res.show === null) continue;
            }
            this._setMonitorDockVisibility(p.index, res.show, isFocused);
            if (!res.bypass) this._perMonitorLastShowState.set(p.key, res.show);
            if (isFocused && !res.bypass) this._lastNonBypassedShowState = res.show;
        }
        this._lastWasBypassed = anyBypass;
        this._updateSpaceBarMenuItemLabel();
    }

    _monitorKeyForIndex(index) {
        const key = this._indexToConnector?.get(index);
        if (key) return key;
        const primary = Main.layoutManager?.primaryIndex ?? 0;
        if (index === primary && this._primaryConnector) return this._primaryConnector;
        return `monitor-${index}`;
    }

    // Decide one screen. Order: bypass app -> session override for the window or
    // app -> saved app rule -> session workspace toggle -> saved workspace rule ->
    // this screen's default. Returns {show, bypass}; show is null when a bypassed
    // app should leave the dock as it is.
    _decideMonitor(monitorIndex, key, mwin, wsIndex) {
        const ids = mwin ? this._getWindowIdentifiers(mwin) : [];
        const appId = ids[0] || null;
        const winId = mwin ? mwin.get_id() : null;
        const appRule = this._resolveMonitorAppState(key, ids);

        if (mwin && appRule === 'bypass') {
            const last = this._perMonitorLastShowState.get(key);
            return {show: (last === undefined) ? null : last, bypass: true};
        }

        const rememberSession = this._kb ? this._kb.get_boolean('remember-session-state') : true;
        if (rememberSession && mwin && appId) {
            const perWindow = this._isPerWindow(appId);
            const sessWinMap = this._perMonitorSessionWindowStates.get(key);
            const sessAppMap = this._perMonitorSessionAppStates.get(key);
            if (perWindow && sessWinMap?.has(winId))
                return {show: sessWinMap.get(winId) === 'show', bypass: false};
            if (!perWindow && sessAppMap) {
                for (const id of ids) {
                    if (sessAppMap.has(id)) return {show: sessAppMap.get(id) === 'show', bypass: false};
                }
            }
        }

        if (appRule === 'hide') return {show: false, bypass: false};
        if (appRule === 'show') return {show: true, bypass: false};

        const ws = this._wsIndexForMonitor(monitorIndex, wsIndex);
        const sessWsMap = this._perMonitorSessionWorkspaceStates.get(key);
        if (sessWsMap?.has(ws)) return {show: sessWsMap.get(ws) === 'show', bypass: false};

        const wsState = this._readMonitorWorkspaceState(key, ws);
        if (wsState === 'false' || wsState === 'hide') return {show: false, bypass: false};
        if (wsState === 'true' || wsState === 'show') return {show: true, bypass: false};

        return {show: this._monitorDefaultShow(key), bypass: false};
    }

    _findSpaceBarMenu() {
        try {
            // 1. Check Main.extensionManager directly for Space Bar's live instance
            if (Main.extensionManager?.lookup) {
                const sbExt = Main.extensionManager.lookup('space-bar@luchrioh');
                const menu = sbExt?.stateObj?.workspacesBar?._button?.menu;
                if (menu) {
                    console.log('Adaptive Dock: Found Space Bar menu via extensionManager');
                    return menu;
                }
            }

            // 2. Space Bar adds its indicator button under metadata.name ('Space Bar')
            const candidateKeys = ['Space Bar', 'space-bar', 'space-bar@luchrioh'];
            for (const key of candidateKeys) {
                const indicator = Main.panel.statusArea?.[key];
                if (indicator?.menu) {
                    console.log(`Adaptive Dock: Found Space Bar menu in statusArea['${key}']`);
                    return indicator.menu;
                }
            }

            // 3. Search panel boxes for WorkspacesButton or 'space-bar' style class
            for (const box of [Main.panel._leftBox, Main.panel._centerBox, Main.panel._rightBox]) {
                if (!box) continue;
                for (const actor of box.get_children()) {
                    const btn = actor._delegate || actor;
                    if (btn?.menu && (
                        btn.styleClass?.includes('space-bar') ||
                        btn.name?.toLowerCase().includes('space') ||
                        btn.constructor?.name?.includes('WorkspacesButton')
                    )) {
                        console.log('Adaptive Dock: Found Space Bar menu in panel box children');
                        return btn.menu;
                    }
                }
            }
        } catch (e) {
            console.warn(`Adaptive Dock: _findSpaceBarMenu failed: ${e.message}`);
        }
        return null;
    }

    _updateSpaceBarMenuItemLabel() {
        if (!this._spaceBarMenuItem) return;
        let currentShow = this._settings?.get_boolean('intellihide') ?? true;
        if (this._isIsolationEnabled() && this._settings) {
            const f = this.getFocusedMonitor();
            currentShow = this._currentMonitorShow(f.connector, f.index);
        }
        this._spaceBarMenuItem.label.text = `Dock: ${currentShow ? 'Shown' : 'Hidden'} (Click to toggle)`;
    }

    _updateSpaceBarIntegration() {
        const enabled = this._kb ? this._kb.get_boolean('integrate-space-bar') : true;
        if (!enabled) {
            this._cleanSpaceBarIntegration();
            return;
        }

        const menu = this._findSpaceBarMenu();
        if (!menu) return;

        // If already attached to this menu, just refresh label
        if (this._spaceBarMenuItem && this._spaceBarMenu === menu) {
            this._updateSpaceBarMenuItemLabel();
            return;
        }

        this._cleanSpaceBarIntegration();
        this._spaceBarMenu = menu;

        // Create the popup menu item
        this._spaceBarMenuItem = new PopupMenu.PopupMenuItem('Dock: (loading…)');
        this._updateSpaceBarMenuItemLabel();

        this._spaceBarMenuItemClickId = this._spaceBarMenuItem.connect('activate', () => {
            this._toggleWorkspace();
            this._updateSpaceBarMenuItemLabel();
        });

        // Insert near manage workspace section or at the bottom before settings
        const items = menu._getMenuItems ? menu._getMenuItems() : menu.box.get_children();
        let insertIndex = items.length;
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const text = item.label?.text || item._delegate?.label?.text || '';
            if (text.includes('Space Bar settings') || text.includes('settings')) {
                insertIndex = i;
                break;
            }
        }

        if (insertIndex >= 0 && insertIndex < items.length) {
            menu.addMenuItem(this._spaceBarMenuItem, insertIndex);
        } else {
            menu.addMenuItem(this._spaceBarMenuItem);
        }

        this._spaceBarMenuOpenId = menu.connect('open-state-changed', () => {
            if (menu.isOpen) {
                this._updateSpaceBarMenuItemLabel();
            }
        });
    }

    _cleanSpaceBarIntegration() {
        if (this._spaceBarMenuItemClickId && this._spaceBarMenuItem) {
            try {
                this._spaceBarMenuItem.disconnect(this._spaceBarMenuItemClickId);
            } catch (_e) {}
            this._spaceBarMenuItemClickId = null;
        }

        if (this._spaceBarMenuOpenId && this._spaceBarMenu) {
            try {
                this._spaceBarMenu.disconnect(this._spaceBarMenuOpenId);
            } catch (_e) {}
            this._spaceBarMenuOpenId = null;
        }

        if (this._spaceBarMenuItem) {
            try {
                this._spaceBarMenuItem.destroy();
            } catch (_e) {}
            this._spaceBarMenuItem = null;
        }
        this._spaceBarMenu = null;
    }
}
