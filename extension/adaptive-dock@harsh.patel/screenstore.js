// On-disk rules, shared by the extension and the settings window. No Shell or
// GTK imports here, so tests/unit can run it with plain gjs.
//
// Every function takes the config folder (normally ~/.config) first.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

// Rule file name used for a screen that does not switch workspaces.
export const ALL_WORKSPACES = 'All workspaces';

// Content of a per-screen workspace file that means "no rule". It is needed on
// the main screen, where a missing file would let the old single-screen rule of
// the same name apply again (and be copied back at the next login).
export const NO_RULE = 'default';

export function paths(configDir) {
    const at = name => GLib.build_filenamev([configDir, name]);
    return {
        apps: at('dock-app-states.json'),
        monitorApps: at('dock-monitor-app-states.json'),
        wsDir: at('dock-workspace-states'),
        seen: at('dock-monitor-seen.json'),
        removedDir: at('dock-monitor-removed'),
    };
}

export function sanitizeWsName(name) {
    return (name || '').replace(/[\/\0]/g, '-').trim();
}

export function exists(path) {
    return GLib.file_test(path, GLib.FileTest.EXISTS);
}

export function readText(path) {
    try {
        const [ok, bytes] = Gio.File.new_for_path(path).load_contents(null);
        return ok ? new TextDecoder().decode(bytes) : null;
    } catch (_e) {
        return null;
    }
}

export function writeText(path, text) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
    GLib.file_set_contents(path, text);
}

export function deleteFile(path) {
    try {
        Gio.File.new_for_path(path).delete(null);
    } catch (_e) {}
}

export function listDir(dir, type) {
    const names = [];
    try {
        const en = Gio.File.new_for_path(dir).enumerate_children('standard::name,standard::type', Gio.FileQueryInfoFlags.NONE, null);
        let info;
        while ((info = en.next_file(null)) !== null) {
            if (info.get_file_type() === type) names.push(info.get_name());
        }
        en.close(null);
    } catch (_e) {}
    return names.sort();
}

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// {value, corrupt}. value is null when the file is missing or unreadable as a
// JSON object; corrupt is true only when there is a file that cannot be used.
export function readJson(path) {
    const text = readText(path);
    if (text === null || text.trim() === '') return {value: null, corrupt: false};
    try {
        const value = JSON.parse(text);
        if (isObject(value)) return {value, corrupt: false};
    } catch (_e) {}
    return {value: null, corrupt: true};
}

// Move a broken file aside before it gets overwritten, so it can be repaired.
export function setAside(path) {
    let target = `${path}.corrupt`;
    for (let i = 1; exists(target); i++) target = `${path}.corrupt-${i}`;
    Gio.File.new_for_path(path).move(Gio.File.new_for_path(target), Gio.FileCopyFlags.NONE, null, null);
    return target;
}

// ---- App rules ----

export function loadMonitorDoc(configDir) {
    const {value, corrupt} = readJson(paths(configDir).monitorApps);
    const doc = value ?? {version: 1, monitors: {}};
    if (!isObject(doc.monitors)) doc.monitors = {};
    return {doc, corrupt, missing: value === null && !corrupt};
}

export function saveMonitorDoc(configDir, doc) {
    const path = paths(configDir).monitorApps;
    if (readJson(path).corrupt) setAside(path);
    writeText(path, JSON.stringify(doc, null, 2));
}

export function readApps(configDir) {
    return readJson(paths(configDir).apps).value ?? {};
}

// Rules for one screen. Before the per-screen file exists, only the main screen
// takes over the old single-screen rules.
export function readMonitorApps(configDir, key, isPrimary) {
    const {doc, missing} = loadMonitorDoc(configDir);
    if (missing) return isPrimary ? readApps(configDir) : {};
    return isObject(doc.monitors[key]) ? {...doc.monitors[key]} : {};
}

// The rule in dict for a window with these app ids: an exact match on any of
// them, else a case-insensitive substring match either way. 'none' without one.
export function resolveApp(dict, ids) {
    if (!dict || !ids || ids.length === 0) return 'none';
    for (const id of ids) {
        if (Object.hasOwn(dict, id) && dict[id]) return dict[id];
    }
    for (const id of ids) {
        const lowerId = id.toLowerCase();
        for (const key in dict) {
            const lowerKey = key.toLowerCase();
            if (lowerId.includes(lowerKey) || lowerKey.includes(lowerId)) return dict[key];
        }
    }
    return 'none';
}

// state: 'show', 'hide', 'bypass' or null (no rule). Writes nothing when the
// rule already is that.
export function setMonitorApp(configDir, key, appId, state, isPrimary) {
    const states = readMonitorApps(configDir, key, isPrimary);
    if ((states[appId] ?? null) === state) return false;
    if (state === null) delete states[appId];
    else states[appId] = state;
    const {doc} = loadMonitorDoc(configDir);
    doc.monitors[key] = states;
    saveMonitorDoc(configDir, doc);
    return true;
}

// ---- Workspace rules ----

export function parseRule(text) {
    const v = (text ?? '').trim();
    if (v === 'show' || v === 'true') return 'show';
    if (v === 'hide' || v === 'false') return 'hide';
    return null;
}

const rootRulePath = (configDir, name) =>
    GLib.build_filenamev([paths(configDir).wsDir, `${sanitizeWsName(name)}.state`]);

const screenRulePath = (configDir, key, name) =>
    GLib.build_filenamev([paths(configDir).wsDir, key, `${sanitizeWsName(name)}.state`]);

export function readWs(configDir, name) {
    return parseRule(readText(rootRulePath(configDir, name)));
}

export function writeWs(configDir, name, value) {
    const path = rootRulePath(configDir, name);
    if (value === null) deleteFile(path);
    else writeText(path, value);
}

// The rule the extension will apply: the screen's own file, else (main screen
// only) the old single-screen file.
export function readMonitorWs(configDir, key, name, isPrimary) {
    const path = screenRulePath(configDir, key, name);
    if (exists(path)) return parseRule(readText(path));
    return isPrimary ? readWs(configDir, name) : null;
}

export function writeMonitorWs(configDir, key, name, value, isPrimary) {
    const path = screenRulePath(configDir, key, name);
    if (value !== null) writeText(path, value);
    else if (isPrimary && exists(rootRulePath(configDir, name))) writeText(path, NO_RULE);
    else deleteFile(path);
}

// Rename a workspace's rule everywhere, including screens that are unplugged.
export function renameWorkspace(configDir, oldName, newName) {
    if (sanitizeWsName(oldName) === sanitizeWsName(newName)) return;
    const move = (from, to) => {
        if (!exists(from)) return;
        Gio.File.new_for_path(from).move(Gio.File.new_for_path(to), Gio.FileCopyFlags.OVERWRITE, null, null);
    };
    move(rootRulePath(configDir, oldName), rootRulePath(configDir, newName));
    for (const key of listDir(paths(configDir).wsDir, Gio.FileType.DIRECTORY))
        move(screenRulePath(configDir, key, oldName), screenRulePath(configDir, key, newName));
}

// ---- Per-screen default (GSettings key monitor-default-states) ----

export function parseMonitorDefaults(text) {
    const out = {};
    try {
        const map = JSON.parse(text || '{}');
        if (isObject(map)) {
            for (const [key, v] of Object.entries(map)) {
                if (v === 'show' || v === 'hide') out[key] = v;
            }
        }
    } catch (_e) {}
    return out;
}

// value: 'show', 'hide' or null (use default-workspace-state). Returns the new
// key text; entries for other screens are kept.
export function setMonitorDefault(text, key, value) {
    const map = parseMonitorDefaults(text);
    if (value === 'show' || value === 'hide') map[key] = value;
    else delete map[key];
    return JSON.stringify(map);
}
