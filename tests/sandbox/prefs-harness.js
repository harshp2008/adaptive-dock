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
const Log = await load('usagelog.js');
const Actions = await load('suggeststore.js');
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

// ---- a made-up usage log: two habits on apps this system has, and one wish ----

const installed = Gio.AppInfo.get_all().filter(a => a.should_show())
    .sort((a, b) => a.get_display_name().localeCompare(b.get_display_name()));
const [habitApp, overrideApp] = installed.slice(-2).map(a => ({
    id: a.get_id().replace(/\.desktop$/, ''), name: a.get_display_name(),
}));
const WISHED = 'org.example.Wished';
const stateDir = GLib.get_user_state_dir();
const made = [];
// Five presses on three earlier days, ten minutes apart, each after some time
// with the app in focus.
for (const [app, screen, shownAfter, rule] of [[habitApp, main, false, undefined], [overrideApp, second, true, 'hide']]) {
    [3, 3, 2, 2, 1].forEach((ago, i) => {
        const t = now - ago * DAY + i * 600 + (rule ? 30000 : 0);
        const base = {ids: [app.id], screen: screen.key, ...(rule ? {rule} : {})};
        made.push({t, e: 'focus', ...base, shown: !shownAfter});
        made.push({t: t + 120, e: 'toggle', ...base, shown: shownAfter});
        made.push({t: t + 180, e: 'end'});
    });
}
const byDay = new Map();
for (const event of made.sort((a, b) => a.t - b.t)) {
    const day = Log.dayName(event.t);
    byDay.set(day, `${byDay.get(day) ?? ''}${JSON.stringify(event)}\n`);
}
for (const [day, text] of byDay)
    Store.writeText(GLib.build_filenamev([Log.usageDir(stateDir), `${day}.jsonl`]), text);
Store.setMonitorApp(CFG, second.key, overrideApp.id, 'hide', false);
Store.writeText(Actions.wishesPath(CFG), JSON.stringify({apps: {[WISHED]: 'hide'}}));

async function run(window, pages, toasts, settings) {
    const [general, apps, workspaces, suggestions] = pages;
    const states = () => JSON.parse(settings.get_string('monitor-default-states'));
    const revision = () => settings.get_int('rules-revision');
    await sleep(1500);

    check('P0 two screens are read, the main one first',
        readScreens().list.length === 2 && main.isPrimary && !second.isPrimary);
    check('P0 four pages', pages.length === 4);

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

    await runSuggestions(window, pages, toasts, settings);
}

async function runSuggestions(window, pages, toasts, settings) {
    const [, apps, , page] = pages;
    // The two virtual screens share a make, so the page adds the connector.
    const on = screen => (main.name === second.name ? `${screen.name} (${screen.connector})` : screen.name);
    const group = () => groupOf(page, 'Suggested rules');
    const history = () => groupOf(page, 'Last 14 days');
    const list = () => rows(group()).map(r => `${r.title}: ${r.subtitle}`);
    const row = (title, part = '') => rows(group()).find(r => r.title === title && r.subtitle.includes(part));
    const press = async widget => {
        widget.emit('clicked');
        await sleep();
    };
    const undoB = byTooltip(group(), 'Undo');
    const redoB = byTooltip(group(), 'Redo');
    const mainRule = id => Store.readMonitorApps(CFG, main.key, true)[id];
    const secondRule = id => Store.readMonitorApps(CFG, second.key, false)[id];
    const decided = () => Actions.loadDecisions(stateDir);
    const logged = () => Log.readEvents(stateDir, Math.floor(Date.now() / 1000)).events.length;

    window.set_visible_page(page);
    await sleep(800);
    const recordRow = rows(page).find(r => r.title === 'Record app usage');
    check('S1 recording is off until the person turns it on', !recordRow.active && !settings.get_boolean('usage-logging'));
    check('S1 two habits and the wish on both screens', rows(group()).length === 4 &&
        rows(group()).map(r => r.title).sort().join('|') === [habitApp.name, overrideApp.name, WISHED, WISHED]
            .map(t => GLib.markup_escape_text(t, -1)).sort().join('|'), list().join(' | '));
    check('S2 the habit says what was seen', row(GLib.markup_escape_text(habitApp.name, -1))?.subtitle ===
        `Hide the dock on ${on(main)} · you hid it 5 times on 3 days`, list().join(' | '));
    check('S2 overriding a rule says so', row(GLib.markup_escape_text(overrideApp.name, -1))?.subtitle ===
        `Show the dock on ${on(second)} · the rule says hide, but you showed it 5 times on 3 days`, list().join(' | '));
    check('S2 a wish says it was asked for', row(WISHED, on(main))?.subtitle === `Hide the dock on ${on(main)} · you asked for this`);
    check('S3 the history lists both apps with time and presses', rows(history()).length === 2 &&
        rows(history())[0].subtitle.includes('15 min') && rows(history())[0].subtitle.includes('you hid it'),
        rows(history()).map(r => r.subtitle).join(' | '));
    check('S3 nothing to undo or redo yet', !undoB.sensitive && !redoB.sensitive);
    shot(window, 'suggestions');

    const habitTitle = GLib.markup_escape_text(habitApp.name, -1);
    const appRow = () => rows(groupOf(apps, 'Per-app dock behaviour')).find(r => r.title === habitTitle);
    const appCombo = rows(groupOf(apps, 'Display Scope'))[0];
    appCombo.selected = 0;
    await sleep();
    const revision = settings.get_int('rules-revision');
    await press(byLabel(row(habitTitle), 'Accept'));
    check('S4 Accept writes the rule for that screen only', mainRule(habitApp.id) === 'hide' && secondRule(habitApp.id) === undefined);
    check('S4 GNOME Shell is told, the row goes, the message offers Undo',
        settings.get_int('rules-revision') === revision + 1 && !row(habitTitle) && toasts.at(-1)?.button_label === 'Undo' &&
        undoB.sensitive);
    check('S4 the Apps page shows the new rule', dropIn(appRow()).selected === 2, `${dropIn(appRow()).selected}`);
    shot(window, 'suggestions-accepted');
    await press(undoB);
    check('S5 Undo takes the rule away and the suggestion returns',
        mainRule(habitApp.id) === undefined && !!row(habitTitle) && redoB.sensitive && dropIn(appRow()).selected === 0);
    await press(redoB);
    check('S6 Redo sets it again', mainRule(habitApp.id) === 'hide' && !row(habitTitle) && !redoB.sensitive);
    toasts.at(-1).emit('button-clicked');
    await sleep();
    check('S7 the message\'s Undo works too', mainRule(habitApp.id) === undefined && !!row(habitTitle));

    await press(byLabel(row(habitTitle), 'Not now'));
    check('S8 Not now hides it for a week without setting a rule',
        !row(habitTitle) && mainRule(habitApp.id) === undefined && Object.keys(decided().snoozed).length === 1);
    await press(undoB);
    check('S8 and Undo brings it back', !!row(habitTitle) && Object.keys(decided().snoozed).length === 0);

    const dismissedRow = () => rows(page).find(r => r.title === 'Dismissed suggestions');
    check('S9 no dismissed row while nothing is dismissed', !shown(dismissedRow()));
    await press(byTooltip(row(WISHED, on(second)), `Dismiss: never suggest this for ${WISHED}`));
    check('S9 Dismiss removes only that screen\'s row',
        !row(WISHED, on(second)) && !!row(WISHED, on(main)) && shown(dismissedRow()) &&
        dismissedRow().subtitle === '1 will not be offered again',
        `${list().join(' | ')} / ${shown(dismissedRow())} ${dismissedRow()?.subtitle}`);
    await press(byLabel(dismissedRow(), 'Allow again'));
    check('S9 "Allow again" offers it again', !!row(WISHED, on(second)) && !shown(dismissedRow()));
    await press(undoB);
    check('S9 and that step can be undone too', !row(WISHED, on(second)) && shown(dismissedRow()),
        `${list().join(' | ')} / ${shown(dismissedRow())} ${JSON.stringify(decided())}`);
    await press(undoB);
    check('S9 as can the dismiss itself', !!row(WISHED, on(second)) && !shown(dismissedRow()));

    const overrideTitle = GLib.markup_escape_text(overrideApp.name, -1);
    await press(byLabel(row(overrideTitle), 'Accept'));
    check('S10 accepting an override changes the rule', secondRule(overrideApp.id) === 'show');
    Store.setMonitorApp(CFG, second.key, overrideApp.id, 'bypass', false);
    await press(undoB);
    check('S10 Undo keeps a rule changed since, and says so',
        secondRule(overrideApp.id) === 'bypass' && toasts.at(-1).title.includes('it was changed since'), toasts.at(-1).title);

    const dialogs = () => {
        const model = Gtk.Window.get_toplevels();
        return Array.from({length: model.get_n_items()}, (_v, i) => model.get_item(i))
            .filter(w => w instanceof Adw.MessageDialog && w.visible);
    };
    const clearRow = rows(page).find(r => r.title === 'Clear history');
    const clearB = byLabel(clearRow, 'Clear…');
    const answer = async response => {
        await press(clearB);
        const dialog = dialogs().at(-1);
        dialog?.response(response);
        dialog?.close();
        await sleep();
        return !!dialog;
    };
    const before = logged();
    check('S11 Clear asks first, and Cancel keeps everything', await answer('cancel') && logged() === before && before > 0);
    const cleared = settings.get_int('usage-cleared');
    await answer('delete');
    check('S11 Delete removes the history and tells GNOME Shell',
        logged() === 0 && settings.get_int('usage-cleared') === cleared + 1 && !shown(history()) && !clearRow.sensitive);
    check('S11 the wishes stay', !!row(WISHED, on(main)));

    recordRow.active = true;
    await sleep();
    check('S12 the switch turns recording on', settings.get_boolean('usage-logging') === true);
    settings.set_boolean('per-monitor-isolation', false);
    await sleep(800);
    check('S13 isolation off: one suggestion with no screen in it', rows(group()).length === 1 &&
        rows(group())[0].subtitle === 'Hide the dock · you asked for this', list().join(' | '));
    await press(byLabel(rows(group())[0], 'Accept'));
    check('S13 and Accept writes the single rule file', Store.readApps(CFG)[WISHED] === 'hide');
    settings.set_boolean('per-monitor-isolation', true);
    await sleep(800);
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
