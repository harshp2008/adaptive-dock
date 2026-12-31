// Settings window parts that depend on which screens are connected: the live
// screen list, the per-screen default rows, and the saved rules of screens that
// are no longer connected.

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {stableMonitorKey} from './monitorkey.js';
import * as Store from './screenstore.js';
import * as Records from './screenrecords.js';

const CFG = GLib.get_user_config_dir();
const now = () => Math.floor(Date.now() / 1000);
const esc = text => GLib.markup_escape_text(text, -1);

// Screens from Mutter, main screen first. ok is false when they can't be read.
export function readScreens() {
    try {
        const bus = Gio.bus_get_sync(Gio.BusType.SESSION, null);
        const res = bus.call_sync('org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig',
            'org.gnome.Mutter.DisplayConfig', 'GetCurrentState', null, null, Gio.DBusCallFlags.NONE, 5000, null);
        const [_serial, monitors, logicalMonitors] = res.recursiveUnpack();
        const names = new Map();
        for (const [spec, _modes, props] of monitors)
            names.set(spec[0], props['display-name'] ?? spec[0]);

        const list = [];
        for (const lm of logicalMonitors) {
            const [_x, _y, _scale, _transform, isPrimary, specs] = lm;
            const connector = specs?.[0]?.[0];
            if (!connector) continue;
            // Rules are stored under the same key the extension uses.
            const key = stableMonitorKey(specs[0], logicalMonitors);
            const name = names.get(connector) || connector;
            list.push({
                key,
                connector,
                name,
                isPrimary: Boolean(isPrimary),
                label: isPrimary ? `${name} (${connector}) — Primary` : `${name} (${connector})`,
            });
        }
        list.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
        return {list, connected: Records.connectedNames(monitors, logicalMonitors), ok: true};
    } catch (e) {
        console.warn(`Adaptive Dock: cannot read the connected screens: ${e.message}`);
        return {list: [], connected: new Set(), ok: false};
    }
}

// The screen list, kept up to date while the window is open.
export class Screens {
    constructor() {
        this._listeners = [];
        this._state = readScreens();
        try {
            this._bus = Gio.bus_get_sync(Gio.BusType.SESSION, null);
            this._signal = this._bus.signal_subscribe('org.gnome.Mutter.DisplayConfig',
                'org.gnome.Mutter.DisplayConfig', 'MonitorsChanged', '/org/gnome/Mutter/DisplayConfig',
                null, Gio.DBusSignalFlags.NONE, () => this.refresh());
        } catch (e) {
            console.warn(`Adaptive Dock: cannot watch for screen changes: ${e.message}`);
        }
    }

    get list() {
        return this._state.list;
    }

    get connected() {
        return this._state.connected;
    }

    get ok() {
        return this._state.ok;
    }

    onChange(fn) {
        this._listeners.push(fn);
    }

    refresh() {
        this._state = readScreens();
        for (const fn of this._listeners) fn();
    }

    destroy() {
        if (this._signal) this._bus.signal_unsubscribe(this._signal);
        this._signal = 0;
        this._listeners = [];
    }
}

// One row per connected screen to choose what it does when no rule applies.
export function buildDefaultsGroup(settings, screens) {
    const group = new Adw.PreferencesGroup({
        title: 'Default for each screen',
        description: 'Used on a screen when no app or workspace rule applies there.',
    });
    let rows = [];
    let built = '';
    let syncing = false;

    // Rows are only rebuilt when the screens change; values are updated in place.
    const build = () => {
        const signature = JSON.stringify(screens.list);
        if (signature === built) return;
        built = signature;
        for (const {row} of rows) {
            group.remove(row);
            row.model = null;
        }
        rows = screens.list.map(screen => {
            const row = new Adw.ComboRow({
                title: esc(screen.name),
                subtitle: screen.isPrimary ? `${screen.connector} · Main screen` : screen.connector,
                model: Gtk.StringList.new(['Default', 'Show dock', 'Hide dock']),
            });
            row.connect('notify::selected', () => {
                if (syncing) return;
                const value = row.selected === 1 ? 'show' : row.selected === 2 ? 'hide' : null;
                settings.set_string('monitor-default-states',
                    Store.setMonitorDefault(settings.get_string('monitor-default-states'), screen.key, value));
            });
            group.add(row);
            return {key: screen.key, row};
        });
    };

    const sync = () => {
        syncing = true;
        build();
        const map = Store.parseMonitorDefaults(settings.get_string('monitor-default-states'));
        const general = settings.get_string('default-workspace-state') === 'hide' ? 'Hide dock' : 'Show dock';
        const inherit = `Default (${general})`;
        for (const {key, row} of rows) {
            if (row.model.get_string(0) !== inherit) row.model.splice(0, 1, [inherit]);
            const selected = map[key] === 'show' ? 1 : map[key] === 'hide' ? 2 : 0;
            if (row.selected !== selected) row.selected = selected;
        }
        // With one screen this repeats the setting above it, unless that screen
        // already has its own value to clear.
        group.visible = settings.get_boolean('per-monitor-isolation') &&
            (screens.list.length > 1 || screens.list.some(s => map[s.key]));
        syncing = false;
    };

    // Settings changes are applied from idle, after the emitting row is done.
    let queued = 0;
    const queue = () => {
        if (queued) return;
        queued = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            queued = 0;
            sync();
            return GLib.SOURCE_REMOVE;
        });
    };
    const ids = ['monitor-default-states', 'default-workspace-state', 'per-monitor-isolation']
        .map(key => settings.connect(`changed::${key}`, queue));
    screens.onChange(queue);
    sync();
    return {
        group,
        destroy: () => {
            ids.forEach(id => settings.disconnect(id));
            if (queued) GLib.source_remove(queued);
            queued = 0;
        },
    };
}

function describe(record) {
    const count = (n, what) => `${n} ${what} rule${n === 1 ? '' : 's'}`;
    const parts = [];
    if (record.lastSeen === null)
        parts.push(record.ageDays === 0 ? 'Not seen yet' : `Not seen for at least ${record.ageDays} days`);
    else if (record.ageDays === 0) parts.push('Last seen today');
    else parts.push(`Last seen ${record.ageDays} day${record.ageDays === 1 ? '' : 's'} ago`);
    if (record.apps) parts.push(count(record.apps, 'app'));
    if (record.workspaces) parts.push(count(record.workspaces, 'workspace'));
    if (record.hasDefault) parts.push('own default');
    return parts.join(' · ');
}

// Saved rules of screens that are not connected, with Remove, Undo and Redo.
export function buildOldScreensGroup(window, settings, screens) {
    const group = new Adw.PreferencesGroup({
        title: 'Screens not connected',
        description: 'Rules saved for screens that are not plugged in. Nothing is removed unless you ask.',
    });
    const readDefaults = () => settings.get_string('monitor-default-states');
    const history = new Records.RemovalHistory(CFG, {
        read: readDefaults,
        write: text => {
            if (text !== readDefaults()) settings.set_string('monitor-default-states', text);
        },
        now,
        // Asked at the time of each step: the screen may be back by now.
        connected: () => readScreens().connected,
    });

    const button = (props, onClick) => {
        const b = new Gtk.Button({valign: Gtk.Align.CENTER, ...props});
        b.connect('clicked', onClick);
        return b;
    };
    let toast = null;
    const tell = (text, undoable = false) => {
        // One at a time, so its Undo always means the step it names.
        toast?.dismiss();
        toast = new Adw.Toast({title: esc(text)});
        if (undoable) {
            toast.button_label = 'Undo';
            toast.connect('button-clicked', () => undo());
        }
        window.add_toast(toast);
    };
    const applied = () => {
        settings.set_int('rules-revision', settings.get_int('rules-revision') + 1);
        sync();
    };
    const run = fn => {
        try {
            fn();
        } catch (e) {
            console.warn(`Adaptive Dock: ${e.message}\n${e.stack}`);
            tell(`That did not work: ${e.message}`);
        }
        applied();
    };
    const remove = keys => run(() => {
        const removed = history.remove(keys);
        if (removed.length > 0) tell(`Removed saved rules for ${removed.join(', ')}`, true);
        else tell('Nothing was removed: that screen is connected');
    });
    const undo = () => run(() => {
        const res = history.undo();
        if (!res) return;
        tell(res.skipped.length === 0
            ? `Restored rules for ${res.keys.join(', ')}`
            : `Restored, but kept newer rules instead of the old ones: ${res.skipped.join(', ')}`);
    });
    const redo = () => run(() => {
        const res = history.redo();
        if (!res) return;
        const parts = [];
        if (res.keys.length > 0) parts.push(`Removed saved rules for ${res.keys.join(', ')}`);
        if (res.skipped.length > 0) parts.push(`Cannot remove again while connected: ${res.skipped.join(', ')}`);
        tell(parts.join('. '), res.keys.length > 0);
    });

    const undoButton = button({icon_name: 'edit-undo-symbolic', tooltip_text: 'Undo removal'}, undo);
    const redoButton = button({icon_name: 'edit-redo-symbolic', tooltip_text: 'Redo removal'}, redo);
    const oldButton = button({
        label: `Remove ${Records.STALE_DAYS}+ days old`,
        tooltip_text: `Remove screens not seen for ${Records.STALE_DAYS} days or more`,
    }, () => remove(Records.staleRecords(CFG, readDefaults(), screens.connected, now())
        .filter(r => r.old).map(r => r.key)));
    const header = new Gtk.Box({spacing: 6, valign: Gtk.Align.CENTER});
    header.append(undoButton);
    header.append(redoButton);
    header.append(oldButton);
    group.set_header_suffix(header);

    let rows = [];
    const sync = () => {
        for (const row of rows) group.remove(row);
        rows = [];
        const records = Records.staleRecords(CFG, readDefaults(), screens.connected, now());
        for (const record of records) {
            const row = new Adw.ActionRow({title: esc(record.key), subtitle: esc(describe(record))});
            row.add_suffix(button({
                icon_name: 'user-trash-symbolic',
                has_frame: false,
                tooltip_text: `Remove rules for ${record.key}`,
            }, () => remove([record.key])));
            group.add(row);
            rows.push(row);
        }
        if (records.length === 0) {
            const row = new Adw.ActionRow({
                title: screens.ok ? 'No saved rules for other screens' : 'Connected screens could not be read',
            });
            group.add(row);
            rows.push(row);
        }
        undoButton.sensitive = history.canUndo;
        redoButton.sensitive = history.canRedo;
        oldButton.sensitive = records.some(r => r.old);
    };

    const stamp = () => {
        try {
            Records.markSeen(CFG, screens.connected, readDefaults(), now());
        } catch (e) {
            console.warn(`Adaptive Dock: could not record connected screens: ${e.message}`);
        }
    };
    screens.onChange(() => {
        stamp();
        sync();
    });
    stamp();
    sync();
    return group;
}
