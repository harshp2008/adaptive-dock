// Drives the real settings window (prefs.js, loaded with GNOME's own
// ExtensionPreferences class) inside the sandbox session made by prefs.sh.
// Usage: gjs -m prefs-harness.js <extension dir> <output dir>

import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import System from 'system';

const [EXT, OUT] = ARGV;
const CFG = GLib.get_user_config_dir();
Gio.Resource.load('/usr/share/gnome-shell/org.gnome.Shell.Extensions.src.gresource')._register();

const load = async name => import(`file://${EXT}/${name}`);
const Store = await load('screenstore.js');
const Records = await load('screenrecords.js');
const {readScreens} = await load('prefs-screens.js');
const Prefs = (await load('prefs.js')).default;

const results = [];
const check = (name, ok, detail = '') => {
    // Collect now, so a warning from a removed widget shows up at the step
    // that removed it rather than at some later one.
    System.gc();
    results.push({name, ok: !!ok});
    // stderr is not buffered, so results survive a hang and a timeout.
    printerr(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !detail ? '' : ` ${detail}`}`);
};
const sleep = (ms = 400) => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    r();
    return GLib.SOURCE_REMOVE;
}));

// ---- finding widgets ----

function* walk(widget) {
    yield widget;
    for (let c = widget.get_first_child(); c; c = c.get_next_sibling()) yield* walk(c);
}
const all = (root, pred) => [...walk(root)].filter(pred);
const shown = w => {
    for (let p = w; p; p = p.get_parent()) {
        if (!p.visible) return false;
    }
    return true;
};
const groupOf = (page, title) => all(page, w => w instanceof Adw.PreferencesGroup && w.title === title)[0];
const rows = group => all(group, w => w instanceof Adw.PreferencesRow);
const rowTitled = (group, title) => rows(group).find(r => r.title === title);
const dropIn = row => all(row, w => w instanceof Gtk.DropDown)[0];
const buttons = (root, pred) => all(root, w => w instanceof Gtk.Button && pred(w));
const byTooltip = (root, text) => buttons(root, b => b.tooltip_text === text)[0];
const byLabel = (root, text) => buttons(root, b => b.label === text)[0];

const read = (...parts) => Store.readText(GLib.build_filenamev([CFG, ...parts]));

// Bring a widget near the top of its scrolled page before a screenshot.
async function scrollTo(widget) {
    let scrolled = widget.get_parent();
    while (scrolled && !(scrolled instanceof Gtk.ScrolledWindow)) scrolled = scrolled.get_parent();
    if (!scrolled) return;
    const [ok, point] = widget.compute_point(scrolled, new Graphene.Point({x: 0, y: 0}));
    if (ok) scrolled.vadjustment.value += point.y - 24;
    await sleep(600);
}

function shot(window, name) {
    const [w, h] = [window.get_width(), window.get_height()];
    const paintable = new Gtk.WidgetPaintable({widget: window});
    const snapshot = new Gtk.Snapshot();
    paintable.snapshot(snapshot, w, h);
    const node = snapshot.to_node();
    if (!node) return false;
    return window.get_native().get_renderer().render_texture(node, null).save_to_png(`${OUT}/${name}.png`);
}

async function setSecondScreen(on) {
    const bus = Gio.bus_get_sync(Gio.BusType.SESSION, null);
    const call = (method, params) => bus.call_sync('org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig',
        'org.gnome.Mutter.DisplayConfig', method, params, null, Gio.DBusCallFlags.NONE, 5000, null);
    const [serial, monitors] = call('GetCurrentState', null).recursiveUnpack();
    const pick = ([spec, modes]) => {
        const cur = modes.find(md => md[6]?.['is-current']) ?? modes.find(md => md[6]?.['is-preferred']) ?? modes[0];
        return {connector: spec[0], mode: cur[0], width: cur[1]};
    };
    const a = pick(monitors.find(m => m[0][0] === 'Meta-0'));
    const b = pick(monitors.find(m => m[0][0] === 'Meta-1'));
    const lms = [[0, 0, 1.0, 0, true, [[a.connector, a.mode, {}]]]];
    if (on) lms.push([a.width, 0, 1.0, 0, false, [[b.connector, b.mode, {}]]]);
    call('ApplyMonitorsConfig', new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})', [serial, 1, lms, {}]));
    await sleep(2000);
}

// ---- saved rules to start from ----

const [main, second] = readScreens().list;
const DAY = 86400;
const now = Math.floor(Date.now() / 1000);
Store.writeText(Store.paths(CFG).apps, '{}');
Store.saveMonitorDoc(CFG, {version: 1, monitors: {
    [main.key]: {},
    'USC-UScreen': {'org.example.Chat': 'show', 'org.example.Editor': 'hide'},
}});
Store.writeMonitorWs(CFG, 'USC-UScreen', 'All workspaces', 'hide', false);
Store.writeMonitorWs(CFG, 'DVI-I-2', 'Code', 'hide', false);
Store.writeWs(CFG, 'Workspace 1', 'hide');
Store.writeText(Store.paths(CFG).seen, JSON.stringify({version: 1, screens: {
    'USC-UScreen': {lastSeen: now - 3 * DAY},
    'DVI-I-2': {lastSeen: now - 45 * DAY},
}}));

async function run(window, pages, toasts, settings) {
    const [general, apps, workspaces] = pages;
    const states = () => JSON.parse(settings.get_string('monitor-default-states'));
    const revision = () => settings.get_int('rules-revision');
    await sleep(1500);

    check('P0 two screens are read, the main one first',
        readScreens().list.length === 2 && main.isPrimary && !second.isPrimary);
    check('P0 three pages', pages.length === 3);

    // ---- Apps page: the per-screen selector (UX audit B1) ----
    window.set_visible_page(apps);
    await sleep();
    const appScope = groupOf(apps, 'Display Scope');
    const appCombo = rows(appScope)[0];
    check('P1 the screen selector is shown with both screens', shown(appScope) && appCombo.model.get_n_items() === 2,
        `${appCombo.model.get_n_items()}`);
    const appRow = rows(groupOf(apps, 'Per-app dock behaviour')).find(r => dropIn(r));
    check('P1 there is at least one app row to edit', !!appRow);
    if (appRow) {
        const id = appRow.subtitle;
        const doc = () => Store.loadMonitorDoc(CFG).doc.monitors;
        appCombo.selected = 1;
        await sleep();
        dropIn(appRow).selected = 2;
        await sleep();
        check('P2 a rule set for the second screen is saved under it only',
            doc()[second.key]?.[id] === 'hide' && doc()[main.key]?.[id] === undefined, JSON.stringify(doc()));
        const before = read('dock-monitor-app-states.json');
        appCombo.selected = 0;
        await sleep();
        check('P2 the main screen shows its own value', dropIn(appRow).selected === 0);
        appCombo.selected = 1;
        await sleep();
        check('P2 switching screens shows the saved rule and writes nothing',
            dropIn(appRow).selected === 2 && read('dock-monitor-app-states.json') === before);
        shot(window, 'apps');
        dropIn(appRow).selected = 0;
        await sleep();
        check('P2 Inherit removes the rule', doc()[second.key]?.[id] === undefined);
    }

    // ---- Workspaces page: per-screen default ----
    window.set_visible_page(workspaces);
    await sleep();
    const defaults = groupOf(workspaces, 'Default for each screen');
    check('P3 one default row per screen', shown(defaults) && rows(defaults).length === 2, `${rows(defaults).length}`);
    check('P3 both start on the general default',
        rows(defaults).every(r => r.selected === 0 && r.model.get_string(0) === 'Default (Show dock)'));
    rows(defaults)[1].selected = 2;
    await sleep();
    check('P4 choosing Hide dock stores it for that screen only',
        JSON.stringify(states()) === JSON.stringify({[second.key]: 'hide'}), JSON.stringify(states()));
    check('P4 the row shows the stored value', rows(defaults)[1].selected === 2);
    shot(window, 'workspaces-screen-defaults');
    settings.set_string('default-workspace-state', 'hide');
    await sleep();
    check('P4 the label follows the general default',
        rows(defaults)[0].model.get_string(0) === 'Default (Hide dock)');
    settings.set_string('default-workspace-state', 'show');
    settings.set_string('monitor-default-states', JSON.stringify({[second.key]: 'show'}));
    await sleep();
    check('P4 a value set from outside is shown', rows(defaults)[1].selected === 1);
    rows(defaults)[1].selected = 0;
    await sleep();
    check('P4 "Default" removes the entry', Object.keys(states()).length === 0, JSON.stringify(states()));

    // ---- Workspaces page: rules ----
    const scope = groupOf(workspaces, 'Display Scope');
    const combo = rows(scope)[0];
    const rules = () => groupOf(workspaces, 'Workspace Rules');
    const addButton = () => byTooltip(rules(), 'Add workspace');
    check('P5 both switch: the second screen lists every workspace',
        (combo.selected = 1, true) && rows(rules()).length === 4, `${rows(rules()).length}`);

    // "Default" on the main screen must not be undone by an older rule.
    combo.selected = 0;
    await sleep();
    const first = () => dropIn(rows(rules())[0]);
    check('P6 the main screen shows the old single-screen rule', first().selected === 2);
    first().selected = 0;
    await sleep();
    combo.selected = 1;
    await sleep();
    check('P6 the second screen does not take the old rule', first().selected === 0);
    combo.selected = 0;
    await sleep();
    check('P6 Default stays Default on the main screen', first().selected === 0 &&
        Store.readMonitorWs(CFG, main.key, 'Workspace 1', true) === null);

    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    mutter.set_boolean('workspaces-only-on-primary', true);
    await sleep(800);
    check('P7 only main switches: the main screen still lists workspaces', rows(rules()).length === 4 && shown(addButton()));
    combo.selected = 1;
    await sleep();
    const one = rows(rules());
    check('P7 the second screen has one "All workspaces" row', one.length === 1 && one[0].title === 'All workspaces',
        one.map(r => r.title).join(','));
    check('P7 the add and remove buttons are hidden there', !shown(addButton()));
    const rev = revision();
    dropIn(one[0]).selected = 2;
    await sleep();
    check('P7 Hide dock is saved as the screen\'s All workspaces rule',
        read('dock-workspace-states', second.key, 'All workspaces.state') === 'hide');
    check('P7 GNOME Shell is told to re-read the rules', revision() === rev + 1, `${revision()} ${rev}`);
    shot(window, 'workspaces-all-workspaces-row');
    mutter.set_boolean('workspaces-only-on-primary', false);
    await sleep(800);
    check('P7 back to both switching: the list returns', rows(rules()).length === 4 && shown(addButton()));

    // ---- General page: screens that are not connected ----
    window.set_visible_page(general);
    await sleep();
    const old = () => groupOf(general, 'Screens not connected');
    const names = () => rows(old()).map(r => r.title);
    const undoB = byTooltip(old(), 'Undo removal');
    const redoB = byTooltip(old(), 'Redo removal');
    const staleB = byLabel(old(), 'Remove 30+ days old');
    check('P8 both absent screens are listed, oldest first', names().join() === 'DVI-I-2,USC-UScreen', names().join());
    check('P8 each says when it was last seen and what it holds',
        rows(old())[0].subtitle === 'Last seen 45 days ago · 1 workspace rule' &&
        rows(old())[1].subtitle === 'Last seen 3 days ago · 2 app rules · 1 workspace rule',
        rows(old()).map(r => r.subtitle).join(' | '));
    check('P8 nothing to undo or redo yet', !undoB.sensitive && !redoB.sensitive && staleB.sensitive);
    await scrollTo(old());
    shot(window, 'general-screens-not-connected');

    staleB.emit('clicked');
    await sleep();
    check('P9 "30+ days old" removes only the old screen', names().join() === 'USC-UScreen' &&
        !GLib.file_test(GLib.build_filenamev([CFG, 'dock-workspace-states', 'DVI-I-2']), GLib.FileTest.EXISTS), names().join());
    check('P9 a message offers Undo', toasts.at(-1)?.button_label === 'Undo' && undoB.sensitive && !staleB.sensitive);
    shot(window, 'general-after-removal');
    undoB.emit('clicked');
    await sleep();
    check('P9 Undo brings it back', names().join() === 'DVI-I-2,USC-UScreen' &&
        read('dock-workspace-states', 'DVI-I-2', 'Code.state') === 'hide' && redoB.sensitive);
    redoB.emit('clicked');
    await sleep();
    check('P9 Redo removes it again', names().join() === 'USC-UScreen' && undoB.sensitive && !redoB.sensitive);
    undoB.emit('clicked');
    await sleep();

    byTooltip(old(), 'Remove rules for USC-UScreen').emit('clicked');
    await sleep();
    check('P10 removing one row takes its app rules too',
        names().join() === 'DVI-I-2' && Store.loadMonitorDoc(CFG).doc.monitors['USC-UScreen'] === undefined);
    toasts.at(-1).emit('button-clicked');
    await sleep();
    check('P10 the message\'s Undo restores them',
        names().join() === 'DVI-I-2,USC-UScreen' &&
        Store.loadMonitorDoc(CFG).doc.monitors['USC-UScreen']?.['org.example.Editor'] === 'hide');

    // ---- screens changing while the window is open ----
    settings.set_string('monitor-default-states', JSON.stringify({[second.key]: 'hide'}));
    await setSecondScreen(false);
    check('P11 unplugged: the selectors hide', !shown(appScope) && !shown(scope) && combo.model.get_n_items() === 1);
    check('P11 unplugged: the screen is listed as not connected', names().includes(second.key), names().join());
    byTooltip(old(), `Remove rules for ${second.key}`).emit('clicked');
    await sleep();
    check('P11 it can be removed while unplugged', !names().includes(second.key) && states()[second.key] === undefined);
    undoB.emit('clicked');
    await sleep();
    check('P11 and restored, default included', names().includes(second.key) && states()[second.key] === 'hide');
    await setSecondScreen(true);
    check('P12 plugged in again: not listed, selectors back',
        !names().includes(second.key) && shown(scope) && combo.model.get_n_items() === 2, names().join());
    redoB.emit('clicked');
    await sleep();
    check('P12 Redo will not remove a connected screen\'s rules',
        states()[second.key] === 'hide' && toasts.at(-1).title.startsWith('Cannot remove again while connected'),
        toasts.at(-1).title);

    // ---- isolation off ----
    settings.set_boolean('per-monitor-isolation', false);
    await sleep(800);
    window.set_visible_page(workspaces);
    await sleep();
    check('P13 isolation off: no screen selector and no per-screen defaults', !shown(scope) && !shown(defaults));
    dropIn(rows(rules())[1]).selected = 2;
    await sleep();
    check('P13 a workspace rule goes to the old single-screen file',
        read('dock-workspace-states', 'Workspace 2.state') === 'hide');
    settings.set_boolean('per-monitor-isolation', true);
    await sleep(800);
    check('P13 isolation on again: selector and defaults return', shown(scope) && shown(defaults));
}

Adw.init();
const loop = GLib.MainLoop.new(null, false);
const dir = Gio.File.new_for_path(EXT);
const [, metadataBytes] = dir.get_child('metadata.json').load_contents(null);
const prefs = new Prefs({...JSON.parse(new TextDecoder().decode(metadataBytes)), dir, path: EXT});
const window = new Adw.PreferencesWindow({title: 'Adaptive Dock'});
const pages = [];
const toasts = [];
const addPage = window.add.bind(window);
window.add = page => {
    pages.push(page);
    addPage(page);
};
const addToast = window.add_toast.bind(window);
window.add_toast = toast => {
    toasts.push(toast);
    addToast(toast);
};
const settings = prefs.getSettings('org.gnome.shell.extensions.adaptive-dock');

prefs.fillPreferencesWindow(window);
window.set_default_size(720, 1500);
window.present();
run(window, pages, toasts, settings)
    .catch(e => check('no exception', false, `${e.message}\n${e.stack}`))
    .finally(() => {
        window.close();
        loop.quit();
    });
// Not run(): after a top-level await that would stop promises from resolving.
await loop.runAsync();

const passed = results.filter(r => r.ok).length;
printerr(`${passed}/${results.length} passed, ${results.length - passed} failed`);
System.exit(passed === results.length ? 0 : 1);
