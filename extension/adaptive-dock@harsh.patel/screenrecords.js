// Saved rules for screens: when each was last connected, and removing the ones
// that are no longer wanted. Nothing is ever removed on its own; the settings
// window does it when asked, and every removal can be undone.
//
// "Connected" is a set holding both the storage key and the connector name of
// every screen Mutter reports (see connectedNames). An empty set means "unknown"
// and nothing is then treated as stale.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import * as Store from './screenstore.js';
import {stableMonitorKey} from './monitorkey.js';

export const STALE_DAYS = 30;
const DAY = 86400;
// lastSeen is only rewritten when it is older than this, so a screen that keeps
// reconnecting does not keep writing the file.
const RESTAMP_SECONDS = 3600;

// physical and logical are the monitor lists from DisplayConfig GetCurrentState.
export function connectedNames(physical, logical) {
    const names = new Set();
    for (const m of physical ?? []) {
        const spec = m?.[0];
        if (!spec?.[0]) continue;
        names.add(spec[0]);
        names.add(stableMonitorKey(spec, logical));
    }
    return names;
}

export function recordKeys(configDir, defaultsText) {
    const {doc} = Store.loadMonitorDoc(configDir);
    return new Set([
        ...Object.keys(doc.monitors),
        ...Store.listDir(Store.paths(configDir).wsDir, Gio.FileType.DIRECTORY),
        ...Object.keys(Store.parseMonitorDefaults(defaultsText)),
    ]);
}

export function loadSeen(configDir) {
    const value = Store.readJson(Store.paths(configDir).seen).value;
    return {version: 1, screens: {...(value?.screens ?? {})}};
}

function saveSeen(configDir, seen) {
    Store.writeText(Store.paths(configDir).seen, JSON.stringify(seen, null, 2));
}

// Stamp the connected screens as seen now, and note when a record for an absent
// screen was first noticed (so records older than this file can age too).
export function markSeen(configDir, connected, defaultsText, now) {
    if (!connected || connected.size === 0) return false;
    const seen = loadSeen(configDir);
    let changed = false;
    for (const key of connected) {
        const e = seen.screens[key] ?? {};
        if (e.lastSeen === undefined || now - e.lastSeen >= RESTAMP_SECONDS) {
            seen.screens[key] = {...e, lastSeen: now};
            changed = true;
        }
    }
    for (const key of recordKeys(configDir, defaultsText)) {
        const e = seen.screens[key];
        if (e?.lastSeen === undefined && e?.firstNoticed === undefined) {
            seen.screens[key] = {...e, firstNoticed: now};
            changed = true;
        }
    }
    if (changed) saveSeen(configDir, seen);
    return changed;
}

function wsRuleFiles(configDir, key) {
    const dir = GLib.build_filenamev([Store.paths(configDir).wsDir, key]);
    return Store.listDir(dir, Gio.FileType.REGULAR).filter(n => n.endsWith('.state'));
}

// Records of screens that are not connected, oldest first.
export function staleRecords(configDir, defaultsText, connected, now) {
    if (!connected || connected.size === 0) return [];
    const {doc} = Store.loadMonitorDoc(configDir);
    const seen = loadSeen(configDir);
    const defaults = Store.parseMonitorDefaults(defaultsText);
    const out = [];
    for (const key of recordKeys(configDir, defaultsText)) {
        if (connected.has(key)) continue;
        const e = seen.screens[key] ?? {};
        const since = e.lastSeen ?? e.firstNoticed ?? now;
        const ageDays = Math.max(0, Math.floor((now - since) / DAY));
        out.push({
            key,
            lastSeen: e.lastSeen ?? null,
            ageDays,
            old: ageDays >= STALE_DAYS,
            apps: Object.keys(doc.monitors[key] ?? {}).length,
            workspaces: wsRuleFiles(configDir, key).length,
            hasDefault: key in defaults,
        });
    }
    return out.sort((a, b) => b.ageDays - a.ageDays || a.key.localeCompare(b.key));
}

// Remove everything saved for these screens. Returns {archive, defaults}: the
// archive holds all of it (and is also written under dock-monitor-removed/), and
// defaults is the new monitor-default-states text.
export function removeRecords(configDir, keys, defaultsText, now) {
    const p = Store.paths(configDir);
    const {doc, corrupt} = Store.loadMonitorDoc(configDir);
    const seen = loadSeen(configDir);
    let defaults = Store.parseMonitorDefaults(defaultsText);
    const archive = {version: 1, removedAt: now, screens: {}};

    for (const key of keys) {
        // A key is one folder name, never a path.
        if (!key || key.includes('/') || key === '.' || key === '..') continue;
        const rules = {};
        for (const name of wsRuleFiles(configDir, key))
            rules[name] = Store.readText(GLib.build_filenamev([p.wsDir, key, name])) ?? '';
        archive.screens[key] = {
            apps: doc.monitors[key] ?? null,
            workspaces: GLib.file_test(GLib.build_filenamev([p.wsDir, key]), GLib.FileTest.IS_DIR) ? rules : null,
            default: defaults[key] ?? null,
            seen: seen.screens[key] ?? null,
        };
    }

    // Save the copy before deleting anything.
    let file = GLib.build_filenamev([p.removedDir, `${now}.json`]);
    for (let i = 1; Store.exists(file); i++) file = GLib.build_filenamev([p.removedDir, `${now}-${i}.json`]);
    Store.writeText(file, JSON.stringify(archive, null, 2));

    let docChanged = false;
    for (const [key, rec] of Object.entries(archive.screens)) {
        if (rec.apps !== null) {
            delete doc.monitors[key];
            docChanged = true;
        }
        if (rec.workspaces !== null) {
            const dir = GLib.build_filenamev([p.wsDir, key]);
            for (const name of Object.keys(rec.workspaces)) Store.deleteFile(GLib.build_filenamev([dir, name]));
            // Fails, and so keeps the folder, if anything else is in it.
            Store.deleteFile(dir);
        }
        delete defaults[key];
        // Stays behind so the extension does not copy rules back from an old
        // connector name (see _migrateConnectorKeys).
        seen.screens[key] = {removedAt: now};
    }
    if (docChanged && !corrupt) Store.saveMonitorDoc(configDir, doc);
    saveSeen(configDir, seen);
    return {archive, defaults: JSON.stringify(defaults), file};
}

// Put an archive back. Anything saved for the screen since the removal is newer
// and is left as it is; those parts are listed in skipped.
export function restoreRecords(configDir, archive, defaultsText) {
    const p = Store.paths(configDir);
    const {doc} = Store.loadMonitorDoc(configDir);
    const seen = loadSeen(configDir);
    const defaults = Store.parseMonitorDefaults(defaultsText);
    const skipped = [];
    let docChanged = false;

    for (const [key, rec] of Object.entries(archive.screens)) {
        if (rec.apps !== null) {
            const now = doc.monitors[key] ?? {};
            for (const [app, state] of Object.entries(now)) {
                if (app in rec.apps && rec.apps[app] !== state) skipped.push(`${key}: ${app}`);
            }
            doc.monitors[key] = {...rec.apps, ...now};
            docChanged = true;
        }
        if (rec.workspaces !== null) {
            const dir = GLib.build_filenamev([p.wsDir, key]);
            GLib.mkdir_with_parents(dir, 0o755);
            for (const [name, content] of Object.entries(rec.workspaces)) {
                const path = GLib.build_filenamev([dir, name]);
                if (!Store.exists(path)) Store.writeText(path, content);
                else if (Store.readText(path) !== content) skipped.push(`${key}: ${name.replace(/\.state$/, '')}`);
            }
        }
        if (rec.default !== null) {
            if (!(key in defaults)) defaults[key] = rec.default;
            else if (defaults[key] !== rec.default) skipped.push(`${key}: default`);
        }
        const {removedAt: _removed, ...since} = seen.screens[key] ?? {};
        seen.screens[key] = {...(rec.seen ?? {}), ...since};
    }

    if (docChanged) Store.saveMonitorDoc(configDir, doc);
    saveSeen(configDir, seen);
    return {defaults: JSON.stringify(defaults), skipped};
}

// Undo and redo for removals. Each removal the user asks for is one step: one
// Undo brings all of it back, one Redo removes it again. Nothing is done
// automatically after a removal, so there is never a second step to revert.
//
// io is {read(): defaultsText, write(defaultsText), now(): seconds,
// connected(): Set}. Connected is asked again at the time of each step, so a
// screen that was plugged back in is left alone; an empty set means unknown and
// nothing is removed.
export class RemovalHistory {
    constructor(configDir, io) {
        this._configDir = configDir;
        this._io = io;
        this._undo = [];
        this._redo = [];
    }

    get canUndo() {
        return this._undo.length > 0;
    }

    get canRedo() {
        return this._redo.length > 0;
    }

    _removable(keys) {
        const connected = this._io.connected();
        if (!connected || connected.size === 0) return [];
        return keys.filter(k => !connected.has(k));
    }

    _apply(keys) {
        const res = removeRecords(this._configDir, keys, this._io.read(), this._io.now());
        this._io.write(res.defaults);
        return res.archive;
    }

    // Returns the screens removed.
    remove(keys) {
        const allowed = this._removable(keys);
        if (allowed.length === 0) return [];
        const archive = this._apply(allowed);
        this._undo.push(archive);
        this._redo = [];
        return Object.keys(archive.screens);
    }

    // Returns {keys, skipped}, or null when there is nothing to undo.
    undo() {
        const archive = this._undo.pop();
        if (!archive) return null;
        const res = restoreRecords(this._configDir, archive, this._io.read());
        this._io.write(res.defaults);
        const keys = Object.keys(archive.screens);
        this._redo.push(keys);
        return {keys, skipped: res.skipped};
    }

    // A screen that is connected again cannot have its removal redone; it is
    // listed in skipped and the rest of the step is redone.
    redo() {
        const keys = this._redo.pop();
        if (!keys) return null;
        const allowed = this._removable(keys);
        if (allowed.length > 0) this._undo.push(this._apply(allowed));
        return {keys: allowed, skipped: keys.filter(k => !allowed.includes(k))};
    }
}
