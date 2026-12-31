// Unit tests for screenstore.js, screenrecords.js and monitorkey.js.
// Run with tests/unit/run.sh, which gives a throwaway folder as the argument.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import System from 'system';
import * as Store from '../../extension/adaptive-dock@harsh.patel/screenstore.js';
import * as Records from '../../extension/adaptive-dock@harsh.patel/screenrecords.js';
import {stableMonitorKey} from '../../extension/adaptive-dock@harsh.patel/monitorkey.js';

const ROOT = ARGV[0];
if (!ROOT) {
    printerr('usage: gjs -m tests/unit/test.js <empty folder>');
    System.exit(2);
}

const tests = [];
const test = (name, fn) => tests.push({name, fn});
let folder = 0;
// A fresh config folder for each test.
const cfg = () => {
    const dir = GLib.build_filenamev([ROOT, `t${++folder}`]);
    GLib.mkdir_with_parents(dir, 0o755);
    return dir;
};
const at = (dir, ...parts) => GLib.build_filenamev([dir, ...parts]);
const ws = (dir, ...parts) => at(dir, 'dock-workspace-states', ...parts);

function eq(actual, expected, what = '') {
    const a = JSON.stringify(actual);
    const b = JSON.stringify(expected);
    if (a !== b) throw new Error(`${what} expected ${b}, got ${a}`);
}

// ---- monitorkey ----

const UScreen = ['DVI-I-1', 'USC', 'UScreen', '0x00000001'];
const logical = specs => specs.map((s, i) => [i * 100, 0, 1.0, 0, i === 0, [s]]);

test('key: built-in panel keeps its connector', () => {
    const spec = ['eDP-1', 'AUO', '0x6db2', '0x0'];
    eq(stableMonitorKey(spec, logical([spec])), 'eDP-1');
});
test('key: other screens use vendor and product', () => {
    eq(stableMonitorKey(UScreen, logical([UScreen])), 'USC-UScreen');
});
test('key: unknown vendor falls back to the connector', () => {
    const spec = ['HDMI-1', 'unknown', 'x', '1'];
    eq(stableMonitorKey(spec, logical([spec])), 'HDMI-1');
});
test('key: of two identical screens the lowest serial keeps the plain name', () => {
    const a = ['DP-1', 'AAA', 'Panel', '1'];
    const b = ['DP-2', 'AAA', 'Panel', '2'];
    eq([stableMonitorKey(a, logical([a, b])), stableMonitorKey(b, logical([a, b]))], ['AAA-Panel', 'AAA-Panel-2']);
});

// ---- per-screen default ----

test('default: invalid text reads as empty', () => {
    eq(Store.parseMonitorDefaults('{bad'), {});
    eq(Store.parseMonitorDefaults('[1]'), {});
    eq(Store.parseMonitorDefaults(''), {});
});
test('default: only show and hide are kept', () => {
    eq(Store.parseMonitorDefaults('{"a":"hide","b":"maybe","c":"show"}'), {a: 'hide', c: 'show'});
});
test('default: setting one screen keeps the others', () => {
    const t = Store.setMonitorDefault('{"eDP-1":"show"}', 'USC-UScreen', 'hide');
    eq(JSON.parse(t), {'eDP-1': 'show', 'USC-UScreen': 'hide'});
});
test('default: null removes only that screen', () => {
    const t = Store.setMonitorDefault('{"eDP-1":"show","USC-UScreen":"hide"}', 'USC-UScreen', null);
    eq(JSON.parse(t), {'eDP-1': 'show'});
});

// ---- workspace rules ----

test('rule text: old true/false and new show/hide', () => {
    eq(['true', 'false\n', 'show', 'hide', 'default', '', null].map(Store.parseRule),
        ['show', 'hide', 'show', 'hide', null, null, null]);
});
test('workspace: the main screen falls back to the old single-screen rule', () => {
    const c = cfg();
    Store.writeWs(c, 'Code', 'hide');
    eq(Store.readMonitorWs(c, 'eDP-1', 'Code', true), 'hide');
});
test('workspace: another screen does not take the old rule', () => {
    const c = cfg();
    Store.writeWs(c, 'Code', 'hide');
    eq(Store.readMonitorWs(c, 'USC-UScreen', 'Code', false), null);
});
test('workspace: Default on the main screen stays Default despite an old rule', () => {
    const c = cfg();
    Store.writeWs(c, 'Code', 'hide');
    Store.writeMonitorWs(c, 'eDP-1', 'Code', 'show', true);
    Store.writeMonitorWs(c, 'eDP-1', 'Code', null, true);
    eq(Store.readMonitorWs(c, 'eDP-1', 'Code', true), null);
    eq(Store.readText(ws(c, 'eDP-1', 'Code.state')), Store.NO_RULE, 'marker');
    eq(Store.readWs(c, 'Code'), 'hide', 'old file is kept');
});
test('workspace: Default deletes the file when there is no old rule', () => {
    const c = cfg();
    Store.writeMonitorWs(c, 'eDP-1', 'Code', 'show', true);
    Store.writeMonitorWs(c, 'eDP-1', 'Code', null, true);
    eq(Store.exists(ws(c, 'eDP-1', 'Code.state')), false);
});
test('workspace: Default on another screen never writes a marker', () => {
    const c = cfg();
    Store.writeWs(c, 'Code', 'hide');
    Store.writeMonitorWs(c, 'USC-UScreen', 'Code', 'show', false);
    Store.writeMonitorWs(c, 'USC-UScreen', 'Code', null, false);
    eq(Store.exists(ws(c, 'USC-UScreen', 'Code.state')), false);
});
test('workspace: rename moves the rule on every screen, plugged in or not', () => {
    const c = cfg();
    Store.writeWs(c, 'Old', 'hide');
    Store.writeMonitorWs(c, 'eDP-1', 'Old', 'show', true);
    Store.writeMonitorWs(c, 'DVI-I-9', 'Old', 'hide', false);
    Store.renameWorkspace(c, 'Old', 'New/er');
    eq([Store.readWs(c, 'New/er'), Store.readMonitorWs(c, 'eDP-1', 'New/er', true), Store.readMonitorWs(c, 'DVI-I-9', 'New/er', false)],
        ['hide', 'show', 'hide']);
    eq(Store.exists(ws(c, 'DVI-I-9', 'Old.state')), false);
});

// ---- app rules ----

test('apps: before the per-screen file exists only the main screen has old rules', () => {
    const c = cfg();
    Store.writeText(at(c, 'dock-app-states.json'), '{"x":"hide"}');
    eq([Store.readMonitorApps(c, 'eDP-1', true), Store.readMonitorApps(c, 'USC-UScreen', false)], [{x: 'hide'}, {}]);
});
test('apps: a rule for another screen does not copy the old rules to it', () => {
    const c = cfg();
    Store.writeText(at(c, 'dock-app-states.json'), '{"x":"hide"}');
    Store.setMonitorApp(c, 'USC-UScreen', 'y', 'show', false);
    eq(Store.readMonitorApps(c, 'USC-UScreen', false), {y: 'show'});
});
test('apps: nothing is written when the rule does not change', () => {
    const c = cfg();
    eq(Store.setMonitorApp(c, 'eDP-1', 'x', null, true), false);
    eq(Store.exists(at(c, 'dock-monitor-app-states.json')), false);
});
test('apps: a broken rule file is moved aside, not overwritten', () => {
    const c = cfg();
    const path = at(c, 'dock-monitor-app-states.json');
    Store.writeText(path, '{"monitors": {"eDP-1": {"keep": "hide"}');
    Store.setMonitorApp(c, 'eDP-1', 'y', 'show', true);
    eq(Store.readText(`${path}.corrupt`), '{"monitors": {"eDP-1": {"keep": "hide"}');
    eq(Store.readMonitorApps(c, 'eDP-1', true), {y: 'show'});
});

// ---- screen records ----

const DAY = 86400;
const T0 = 1800000000;
const HERE = new Set(['eDP-1']);

// Saved rules for the laptop, an unplugged tablet and an old connector name.
function filled() {
    const c = cfg();
    Store.setMonitorApp(c, 'eDP-1', 'a', 'hide', true);
    Store.setMonitorApp(c, 'USC-UScreen', 'b', 'show', false);
    Store.setMonitorApp(c, 'USC-UScreen', 'c', 'hide', false);
    Store.writeMonitorWs(c, 'USC-UScreen', 'Code', 'hide', false);
    Store.writeMonitorWs(c, 'DVI-I-2', 'Chat', 'show', false);
    Store.writeMonitorWs(c, 'eDP-1', 'Code', 'show', true);
    return c;
}
const DEFAULTS = '{"USC-UScreen":"hide","eDP-1":"show"}';

// A snapshot of everything the removal may touch.
function snapshot(c, defaults) {
    const {doc} = Store.loadMonitorDoc(c);
    const out = {apps: {}, ws: {}, defaults: Store.parseMonitorDefaults(defaults)};
    for (const k of Object.keys(doc.monitors).sort()) out.apps[k] = doc.monitors[k];
    for (const k of Store.listDir(ws(c), Gio.FileType.DIRECTORY)) {
        out.ws[k] = {};
        for (const f of Store.listDir(ws(c, k), Gio.FileType.REGULAR)) out.ws[k][f] = Store.readText(ws(c, k, f));
    }
    out.defaults = Object.fromEntries(Object.entries(out.defaults).sort());
    return out;
}

function history(c, state = {}) {
    state.defaults ??= DEFAULTS;
    state.connected ??= HERE;
    state.now ??= T0;
    const io = {
        read: () => state.defaults,
        write: t => (state.defaults = t),
        now: () => state.now,
        connected: () => state.connected,
    };
    return {h: new Records.RemovalHistory(c, io), state};
}

test('connected names hold both the connector and the storage key', () => {
    const edp = ['eDP-1', 'AUO', 'p', 's'];
    const names = Records.connectedNames([[edp, [], {}], [UScreen, [], {}]], logical([edp, UScreen]));
    eq([...names].sort(), ['DVI-I-1', 'USC-UScreen', 'eDP-1']);
});
test('connected names: a screen that is on but disabled still counts', () => {
    const off = ['DP-3', 'AAA', 'Panel', '1'];
    eq([...Records.connectedNames([[off, [], {}]], [])].sort(), ['AAA-Panel', 'DP-3']);
});
test('seen: connected screens are stamped and unknown records are noted', () => {
    const c = filled();
    Records.markSeen(c, HERE, DEFAULTS, T0);
    const s = Records.loadSeen(c).screens;
    eq([s['eDP-1'].lastSeen, s['USC-UScreen'].firstNoticed, s['DVI-I-2'].firstNoticed], [T0, T0, T0]);
});
test('seen: a recent stamp is not rewritten', () => {
    const c = filled();
    Records.markSeen(c, HERE, DEFAULTS, T0);
    eq(Records.markSeen(c, HERE, DEFAULTS, T0 + 60), false);
    eq(Records.markSeen(c, HERE, DEFAULTS, T0 + 3600), true);
    eq(Records.loadSeen(c).screens['eDP-1'].lastSeen, T0 + 3600);
});
test('seen: unknown connected set stamps nothing', () => {
    const c = filled();
    eq(Records.markSeen(c, new Set(), DEFAULTS, T0), false);
    eq(Store.exists(at(c, 'dock-monitor-seen.json')), false);
});
test('stale: connected screens are never listed', () => {
    const c = filled();
    eq(Records.staleRecords(c, DEFAULTS, HERE, T0).map(r => r.key).sort(), ['DVI-I-2', 'USC-UScreen']);
});
test('stale: nothing is listed when the connected screens are unknown', () => {
    eq(Records.staleRecords(filled(), DEFAULTS, new Set(), T0), []);
});
test('stale: old from 30 days, not at 29', () => {
    const c = filled();
    Records.markSeen(c, new Set(['eDP-1', 'USC-UScreen']), DEFAULTS, T0);
    const at29 = Records.staleRecords(c, DEFAULTS, HERE, T0 + 29 * DAY + DAY - 1).find(r => r.key === 'USC-UScreen');
    const at30 = Records.staleRecords(c, DEFAULTS, HERE, T0 + 30 * DAY).find(r => r.key === 'USC-UScreen');
    eq([at29.ageDays, at29.old, at30.ageDays, at30.old], [29, false, 30, true]);
});
test('stale: counts what each screen has saved', () => {
    const r = Records.staleRecords(filled(), DEFAULTS, HERE, T0).find(x => x.key === 'USC-UScreen');
    eq([r.apps, r.workspaces, r.hasDefault, r.lastSeen], [2, 1, true, null]);
});
test('remove: takes the screen out everywhere and keeps a copy', () => {
    const c = filled();
    const res = Records.removeRecords(c, ['USC-UScreen'], DEFAULTS, T0);
    const s = snapshot(c, res.defaults);
    eq([Object.keys(s.apps), Object.keys(s.ws), s.defaults], [['eDP-1'], ['DVI-I-2', 'eDP-1'], {'eDP-1': 'show'}]);
    const copy = JSON.parse(Store.readText(res.file));
    eq(copy.screens['USC-UScreen'].apps, {b: 'show', c: 'hide'});
});
test('remove: a key that is a path is ignored', () => {
    const c = filled();
    const before = snapshot(c, DEFAULTS);
    const res = Records.removeRecords(c, ['..', '.', 'eDP-1/..', ''], DEFAULTS, T0);
    eq(snapshot(c, res.defaults), before);
});

// ---- undo and redo ----

test('undo: one removal is one step and one undo brings all of it back', () => {
    const c = filled();
    const {h, state} = history(c);
    const before = snapshot(c, state.defaults);
    eq(h.remove(['USC-UScreen', 'DVI-I-2']), ['USC-UScreen', 'DVI-I-2']);
    eq(h.undo().skipped, []);
    eq(snapshot(c, state.defaults), before);
    eq([h.canUndo, h.canRedo], [false, true]);
});
test('redo: removes the same screens again, and can be undone again', () => {
    const c = filled();
    const {h, state} = history(c);
    const before = snapshot(c, state.defaults);
    h.remove(['USC-UScreen']);
    const after = snapshot(c, state.defaults);
    h.undo();
    eq(h.redo().keys, ['USC-UScreen']);
    eq(snapshot(c, state.defaults), after);
    h.undo();
    eq(snapshot(c, state.defaults), before);
});
test('undo: two removals are two steps, undone newest first', () => {
    const c = filled();
    const {h, state} = history(c);
    const s0 = snapshot(c, state.defaults);
    h.remove(['USC-UScreen']);
    const s1 = snapshot(c, state.defaults);
    h.remove(['DVI-I-2']);
    const s2 = snapshot(c, state.defaults);
    eq(h.undo().keys, ['DVI-I-2']);
    eq(snapshot(c, state.defaults), s1);
    eq(h.undo().keys, ['USC-UScreen']);
    eq(snapshot(c, state.defaults), s0);
    h.redo();
    eq(snapshot(c, state.defaults), s1, 'redo mirrors the order');
    h.redo();
    eq(snapshot(c, state.defaults), s2);
});
test('redo: a new removal clears what could be redone', () => {
    const c = filled();
    const {h} = history(c);
    h.remove(['USC-UScreen']);
    h.undo();
    h.remove(['DVI-I-2']);
    eq([h.canRedo, h.redo()], [false, null]);
});
test('undo: with nothing to undo or redo nothing happens', () => {
    const c = filled();
    const {h, state} = history(c);
    const before = snapshot(c, state.defaults);
    eq([h.undo(), h.redo()], [null, null]);
    eq(snapshot(c, state.defaults), before);
});
test('undo: rules saved since the removal are kept and reported', () => {
    const c = filled();
    const {h, state} = history(c);
    h.remove(['USC-UScreen']);
    Store.setMonitorApp(c, 'USC-UScreen', 'b', 'hide', false);
    Store.writeMonitorWs(c, 'USC-UScreen', 'Code', 'show', false);
    state.defaults = Store.setMonitorDefault(state.defaults, 'USC-UScreen', 'show');
    eq(h.undo().skipped, ['USC-UScreen: b', 'USC-UScreen: Code', 'USC-UScreen: default']);
    const s = snapshot(c, state.defaults);
    eq([s.apps['USC-UScreen'], s.ws['USC-UScreen']['Code.state'], s.defaults['USC-UScreen']],
        [{b: 'hide', c: 'hide'}, 'show', 'show']);
});
test('remove: a connected screen is refused', () => {
    const c = filled();
    const {h, state} = history(c);
    const before = snapshot(c, state.defaults);
    eq(h.remove(['eDP-1']), []);
    eq([snapshot(c, state.defaults), h.canUndo], [before, false]);
});
test('remove: refused while the connected screens are unknown', () => {
    const c = filled();
    const {h} = history(c, {connected: new Set()});
    eq(h.remove(['USC-UScreen']), []);
});
test('redo: a screen plugged back in is left alone and reported', () => {
    const c = filled();
    const {h, state} = history(c);
    h.remove(['USC-UScreen', 'DVI-I-2']);
    h.undo();
    state.connected = new Set(['eDP-1', 'USC-UScreen']);
    const res = h.redo();
    eq([res.keys, res.skipped], [['DVI-I-2'], ['USC-UScreen']]);
    const s = snapshot(c, state.defaults);
    eq([Object.keys(s.apps).sort(), Object.keys(s.ws).sort()], [['USC-UScreen', 'eDP-1'], ['USC-UScreen', 'eDP-1']]);
});

test('remove: leaves a marker that restore clears', () => {
    const c = filled();
    const {h} = history(c);
    h.remove(['USC-UScreen']);
    eq(Records.loadSeen(c).screens['USC-UScreen'], {removedAt: T0});
    h.undo();
    eq(Records.loadSeen(c).screens['USC-UScreen']?.removedAt, undefined);
});
test('seen: rules saved again for a removed screen start to age', () => {
    const c = filled();
    Records.removeRecords(c, ['USC-UScreen'], DEFAULTS, T0);
    Store.setMonitorApp(c, 'USC-UScreen', 'z', 'show', false);
    Records.markSeen(c, HERE, DEFAULTS, T0 + DAY);
    const r = Records.staleRecords(c, DEFAULTS, HERE, T0 + 41 * DAY).find(x => x.key === 'USC-UScreen');
    eq([r.ageDays, r.old], [40, true]);
});

let failed = 0;
for (const t of tests) {
    try {
        t.fn();
        print(`PASS ${t.name}`);
    } catch (e) {
        failed++;
        print(`FAIL ${t.name}: ${e.message}`);
    }
}
print(`${tests.length - failed}/${tests.length} passed, ${failed} failed, 0 skipped`);
System.exit(failed ? 1 : 0);
