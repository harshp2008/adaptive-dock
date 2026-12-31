// Sandbox-only test driver for Adaptive Dock (experiments 07 and 09).
// Runs inside a headless gnome-shell, drives real Wayland test windows, and
// writes results to $XDG_STATE_HOME/adtest/results.json. ADTEST_SCENARIO picks
// the run: two (default), upgrade, legacy, zero, usage or open; see
// tests/sandbox/run.sh.
// Never install this into a real session.
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const STATE = GLib.build_filenamev([GLib.get_user_state_dir(), 'adtest']);
const CFG = GLib.get_user_config_dir();
const WIN_JS = GLib.getenv('ADTEST_WIN_JS');

const sleep = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    r();
    return GLib.SOURCE_REMOVE;
}));

// GNOME disables and re-enables extensions that come after one being toggled
// (T10 toggles Adaptive Dock), so the run must start only once per shell.
let started = false;

export default class AdTest extends Extension {
    enable() {
        if (started) return;
        started = true;
        GLib.mkdir_with_parents(STATE, 0o755);
        this._results = [];
        this._log = [];
        const scenario = GLib.getenv('ADTEST_SCENARIO') ?? 'two';
        const run = {
            two: () => this._run(),
            upgrade: () => this._runUpgrade(),
            legacy: () => this._runLegacy(),
            zero: () => this._runZero(),
            usage: () => this._runUsage(),
            open: () => this._runOpen(),
        }[scenario];
        run().catch(e => {
            this._check(`no exception in scenario ${scenario}`, false, e.message);
            this._note(`FATAL ${e.message}\n${e.stack}`);
        }).finally(() => this._write(true));
    }

    disable() {}

    _note(s) {
        this._log.push(s);
        console.log(`ADTEST: ${s}`);
    }

    _write(done = false) {
        const out = {done, results: this._results, log: this._log};
        GLib.file_set_contents(GLib.build_filenamev([STATE, 'results.json']), JSON.stringify(out, null, 2));
    }

    _check(name, ok, detail = '') {
        this._results.push({name, ok: !!ok, detail});
        this._note(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`);
        this._write();
    }

    get ad() {
        return Main.extensionManager.lookup('adaptive-dock@harsh.patel')?.stateObj;
    }

    async _dtd() {
        if (this._dtdMod) return this._dtdMod;
        const ext = Main.extensionManager.lookup('dash-to-dock@micxgx.gmail.com');
        this._dtdMod = await import(ext.dir.get_child('extension.js').get_uri());
        return this._dtdMod;
    }

    async docks() {
        const m = await this._dtd();
        return m.dockManager?._allDocks ?? [];
    }

    async dockShown(i) {
        const d = (await this.docks()).find(x => x.monitorIndex === i);
        return d ? d._intellihideIsEnabled : undefined;
    }

    async snapshot() {
        const out = [];
        for (let i = 0; i < Main.layoutManager.monitors.length; i++) out.push(await this.dockShown(i));
        return out;
    }

    spawn(appId, title = appId) {
        const [, pid] = GLib.spawn_async(null, ['gjs', WIN_JS, appId, title], null, GLib.SpawnFlags.SEARCH_PATH, null);
        return pid;
    }

    findWin(appId) {
        return global.display.list_all_windows().find(w => w.get_wm_class() === appId || w.get_gtk_application_id?.() === appId) ?? null;
    }

    async openOn(appId, monitor, ws = null, title = appId) {
        this.spawn(appId, title);
        let w = null;
        for (let t = 0; t < 60 && !w; t++) {
            await sleep(100);
            w = this.findWin(appId);
        }
        if (!w) throw new Error(`window ${appId} never appeared`);
        await sleep(300);
        if (ws !== null) w.change_workspace_by_index(ws, false);
        w.move_to_monitor(monitor);
        await sleep(300);
        return w;
    }

    focus(w) {
        w.activate(global.get_current_time());
    }

    writeAppRules(doc) {
        GLib.file_set_contents(GLib.build_filenamev([CFG, 'dock-monitor-app-states.json']), JSON.stringify({version: 1, monitors: doc}, null, 2));
        this.ad._loadMonitorAppStates();
        // The extension also watches this file, but the watch falls back to slow
        // polling when the machine is out of inotify instances.
        this.ad._apply(true);
    }

    wsRule(key, wsName, state) {
        const dir = GLib.build_filenamev([CFG, 'dock-workspace-states', key]);
        GLib.mkdir_with_parents(dir, 0o755);
        const p = GLib.build_filenamev([dir, `${wsName}.state`]);
        if (state === null) {
            try {
                Gio.File.new_for_path(p).delete(null);
            } catch (_e) {}
        } else {
            GLib.file_set_contents(p, state);
        }
    }

    legacyWsRule(wsName, state) {
        const dir = GLib.build_filenamev([CFG, 'dock-workspace-states']);
        GLib.mkdir_with_parents(dir, 0o755);
        GLib.file_set_contents(GLib.build_filenamev([dir, `${wsName}.state`]), state);
    }

    async apply() {
        this.ad._apply(true);
        await sleep(400);
    }

    setOnlyPrimary(v) {
        new Gio.Settings({schema_id: 'org.gnome.mutter'}).set_boolean('workspaces-only-on-primary', v);
    }

    async displayCall(method, params) {
        const bus = Gio.bus_get_sync(Gio.BusType.SESSION, null);
        return new Promise((resolve, reject) => {
            bus.call('org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig', 'org.gnome.Mutter.DisplayConfig',
                method, params, null, Gio.DBusCallFlags.NONE, 5000, null, (c, res) => {
                    try {
                        resolve(c.call_finish(res));
                    } catch (e) {
                        reject(e);
                    }
                });
        });
    }

    // Turn the second screen off (like UScreen dropping) or back on, with
    // ApplyMonitorsConfig method 1 (temporary).
    async setSecondScreen(on) {
        const st = (await this.displayCall('GetCurrentState', null)).recursiveUnpack();
        const [serial, monitors] = st;
        const pick = m => {
            const [spec, modes] = m;
            const cur = modes.find(md => md[6]?.['is-current']) ?? modes.find(md => md[6]?.['is-preferred']) ?? modes[0];
            return {connector: spec[0], mode: cur[0], width: cur[1]};
        };
        const a = pick(monitors[0]);
        const lms = [[0, 0, 1.0, 0, true, [[a.connector, a.mode, {}]]]];
        if (on && monitors[1]) {
            const b = pick(monitors[1]);
            lms.push([a.width, 0, 1.0, 0, false, [[b.connector, b.mode, {}]]]);
        }
        const v = new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})', [serial, 1, lms, {}]);
        await this.displayCall('ApplyMonitorsConfig', v);
        await sleep(1500);
    }

    dtdSettings() {
        const src = Gio.SettingsSchemaSource.new_from_directory(
            Main.extensionManager.lookup('dash-to-dock@micxgx.gmail.com').dir.get_child('schemas').get_path(),
            Gio.SettingsSchemaSource.get_default(), false);
        return new Gio.Settings({settings_schema: src.lookup('org.gnome.shell.extensions.dash-to-dock', true)});
    }

    exists(...parts) {
        return GLib.file_test(GLib.build_filenamev([CFG, ...parts]), GLib.FileTest.EXISTS);
    }

    read(...parts) {
        try {
            const [, bytes] = GLib.file_get_contents(GLib.build_filenamev([CFG, ...parts]));
            return new TextDecoder().decode(bytes);
        } catch (_e) {
            return null;
        }
    }

    hasHooks(docks) {
        return docks.some(d => Object.prototype.hasOwnProperty.call(d, '_updateVisibilityMode'));
    }

    // Per-monitor isolation switched off: the old single-setting path.
    async _runLegacy() {
        await sleep(5000);
        const ad = this.ad;
        if (!ad) throw new Error('Adaptive Dock not running');
        const dtd = this.dtdSettings();
        const state = async () => ({global: dtd.get_boolean('intellihide'), docks: await this.snapshot()});
        const all = async (name, show) => {
            const s = await state();
            this._check(name, s.global === show && s.docks.length === 2 && s.docks.every(v => v === show), JSON.stringify(s));
        };
        const rules = async doc => {
            GLib.file_set_contents(GLib.build_filenamev([CFG, 'dock-app-states.json']), JSON.stringify(doc));
            ad._loadAppStates();
        };
        const settle = () => sleep(700);

        this.setOnlyPrimary(false);
        this._check('L0 isolation is off', ad._isIsolationEnabled() === false);
        this._check('L0 two docks and no dock is hooked', (await this.docks()).length === 2 && !this.hasHooks(await this.docks()));
        this._check('L0 no per-screen rule file is created', !this.exists('dock-monitor-app-states.json'));

        await rules({'test.Movie': 'hide', 'test.Chrome': 'show'});
        const movie = await this.openOn('test.Movie', 0, 0);
        const chrome = await this.openOn('test.Chrome', 1, 0);
        this.focus(movie);
        await settle();
        await all('L1 hide rule on the laptop hides both docks', false);
        this.focus(chrome);
        await settle();
        await all('L2 show rule on the tablet shows both docks', true);
        movie.move_to_monitor(1);
        await sleep(400);
        this.focus(movie);
        await settle();
        await all('L3 hide rule on the tablet hides both docks', false);
        movie.move_to_monitor(0);

        this.focus(chrome);
        await settle();
        ad._toggleApp();
        await settle();
        await all('L4 app shortcut hides both docks', false);
        ad._toggleApp();
        await settle();
        await all('L4 second press shows both docks', true);

        const other = await this.openOn('test.Other', 0, 0);
        this.legacyWsRule('Workspace 1', 'hide');
        this.focus(other);
        await this.apply();
        await all('L5 old workspace rule hides both docks', false);
        GLib.unlink(GLib.build_filenamev([CFG, 'dock-workspace-states', 'Workspace 1.state']));
        await this.apply();
        await all('L5 without the rule both docks show again', true);

        ad._kb.set_string('default-workspace-state', 'hide');
        await settle();
        await all('L6 default hide applies to both docks', false);
        ad._kb.set_string('default-workspace-state', 'show');
        await settle();
        await all('L6 default show applies to both docks', true);

        ad._kb.set_boolean('persist-workspace-shortcut-state', true);
        ad._toggleWorkspace();
        await settle();
        await all('L7 workspace shortcut hides both docks', false);
        this._check('L7 the rule is saved in the old single-screen file',
            this.read('dock-workspace-states', 'Workspace 1.state') === 'hide' && !this.exists('dock-workspace-states', 'Meta'),
            `${this.read('dock-workspace-states', 'Workspace 1.state')}`);
        ad._toggleWorkspace();
        ad._kb.set_boolean('persist-workspace-shortcut-state', false);
        await settle();

        // A "/" cannot be in a file name; the rule is saved with "-" instead.
        const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        wm.set_strv('workspace-names', ['Code/Notes']);
        await settle();
        ad._sessionWorkspaceStates.clear(); // L7's shortcut presses outrank saved rules
        this.legacyWsRule('Code-Notes', 'hide');
        await this.apply();
        await all('L10 a rule for a workspace with "/" in its name is found', false);
        GLib.unlink(GLib.build_filenamev([CFG, 'dock-workspace-states', 'Code-Notes.state']));
        wm.reset('workspace-names');
        await this.apply();
        await all('L10 both docks show again', true);

        // Turning isolation on and off again.
        ad._sessionAppStates.clear();
        ad._sessionWorkspaceStates.clear();
        GLib.unlink(GLib.build_filenamev([CFG, 'dock-workspace-states', 'Workspace 1.state']));
        ad._kb.set_boolean('per-monitor-isolation', true);
        await sleep(1200);
        const k0 = ad._monitorKeyForIndex(0);
        this.writeAppRules({[k0]: {'test.Movie': 'hide'}});
        this.focus(movie);
        await settle();
        let s = await this.snapshot();
        this._check('L8 isolation on: only the laptop dock hides', s[0] === false && s[1] === true, JSON.stringify(s));
        ad._kb.set_boolean('per-monitor-isolation', false);
        await sleep(1200);
        this._check('L9 isolation off again removes every hook', !this.hasHooks(await this.docks()));
        this.focus(movie);
        await this.apply();
        await all('L9 and both docks follow the single setting', false);
        this.focus(chrome);
        await settle();
        await all('L9 both docks show again', true);
        this._note('END');
    }

    // First start over single-screen rule files, which run.sh seeds before the
    // shell starts. The main screen takes them over; a second screen does not.
    async _runUpgrade() {
        await sleep(5000);
        const ad = this.ad;
        if (!ad) throw new Error('Adaptive Dock not running');
        this.setOnlyPrimary(false);
        const [k0, k1] = [ad._monitorKeyForIndex(0), ad._monitorKeyForIndex(1)];
        const doc = JSON.parse(this.read('dock-monitor-app-states.json') ?? 'null');
        this._check('U1 old app rules are copied to the main screen only',
            doc?.monitors?.[k0]?.['test.Movie'] === 'hide' && doc?.monitors?.[k1] === undefined, JSON.stringify(doc));
        this._check('U2 old workspace rules are copied to the main screen only',
            this.read('dock-workspace-states', k0, 'Workspace 1.state') === 'hide' &&
            !this.exists('dock-workspace-states', k1));
        this._check('U3 the old files are left as they were',
            this.read('dock-app-states.json') === '{"test.Movie":"hide"}' &&
            this.read('dock-workspace-states', 'Workspace 1.state') === 'hide');

        const show = async (name, want) => {
            await this.apply();
            const s = await this.snapshot();
            this._check(name, JSON.stringify(s) === JSON.stringify(want), JSON.stringify(s));
        };
        const movie = await this.openOn('test.Movie', 0, 0);
        this.focus(movie);
        await show('U4 the old app rule still hides the main dock; the second dock shows', [false, true]);
        movie.move_to_monitor(1);
        await sleep(500);
        this.focus(movie);
        await show('U5 on the second screen the old rule does not apply; the main dock follows the old workspace rule', [false, true]);
        const other = await this.openOn('test.Other', 0, 0);
        this.focus(other);
        await show('U6 an app without a rule gets the old workspace rule on the main screen', [false, true]);
        this._note('END');
    }

    // No monitor at all. run.sh seeds old rule files before the shell starts.
    async _runZero() {
        await sleep(8000);
        const ad = this.ad;
        this._check('Z0 the shell runs with no monitor', Main.layoutManager.monitors.length === 0, `${Main.layoutManager.monitors.length}`);
        this._check('Z1 Adaptive Dock is enabled', !!ad && !!ad._kb);
        if (!ad) return;
        const dtd = this.dtdSettings();
        const before = dtd.get_boolean('intellihide');
        const untouched = () => this.read('dock-app-states.json') === '{"test.Legacy":"hide"}' &&
            this.read('dock-workspace-states', 'Workspace 1.state') === 'hide';
        const noInvented = () => ['eDP-1', 'primary', 'monitor-0'].filter(k => this.exists('dock-workspace-states', k));

        this._check('Z2 no screen name is made up', ad._monitorsResolved === false, `primary=${ad._primaryConnector}`);
        this._check('Z2 no per-screen rule file is created', !this.exists('dock-monitor-app-states.json'));
        this._check('Z2 no per-screen rule folder is created', noInvented().length === 0, noInvented().join(','));
        this._check('Z3 old rule files are unchanged', untouched());

        for (const isolated of [true, false]) {
            ad._kb.set_boolean('per-monitor-isolation', isolated);
            await sleep(300);
            const name = isolated ? 'isolation on' : 'isolation off';
            let error = '';
            try {
                ad._apply(true);
                ad._apply(false);
                ad._toggleApp();
                ad._toggleWorkspace();
                ad.getFocusedMonitor();
            } catch (e) {
                error = e.message;
            }
            await sleep(500);
            this._check(`Z4 ${name}: re-check and both shortcuts do not fail`, error === '', error);
            this._check(`Z4 ${name}: the dock setting is not written`, dtd.get_boolean('intellihide') === before);
            this._check(`Z4 ${name}: no toggle is remembered`,
                ad._sessionWorkspaceStates.size === 0 && ad._perMonitorSessionWorkspaceStates.size === 0);
        }
        ad._kb.set_boolean('per-monitor-isolation', true);

        const uuid = 'adaptive-dock@harsh.patel';
        await Main.extensionManager.disableExtension(uuid);
        await sleep(500);
        await Main.extensionManager.enableExtension(uuid);
        await sleep(2500);
        this._check('Z5 disable and enable again works', !!this.ad?._kb && this.ad._monitorsResolved === false);
        this._check('Z5 still nothing made up or changed', noInvented().length === 0 && untouched() && !this.exists('dock-monitor-app-states.json'));
        this._note('END');
    }

    // Open the settings window the way GNOME does, in its Extensions service.
    async _runOpen() {
        await sleep(5000);
        Main.extensionManager.openExtensionPrefs('adaptive-dock@harsh.patel', '', {});
        const find = () => global.display.list_all_windows().find(w => w.get_title() === 'Adaptive Dock');
        for (let t = 0; t < 150 && !find(); t++) await sleep(200);
        this._check('O1 GNOME opens the settings window', !!find());
        await sleep(4000);
        this._check('O2 the window is still open a few seconds later', !!find());
        this._note('END');
    }

    // The usage log and the suggestions made from it (experiment 10).
    async _runUsage() {
        await sleep(5000);
        const ad = this.ad;
        if (!ad) throw new Error('Adaptive Dock not running');
        const uuid = 'adaptive-dock@harsh.patel';
        const dir = Main.extensionManager.lookup(uuid).dir;
        const load = name => import(dir.get_child(name).get_uri());
        const Log = await load('usagelog.js');
        const Engine = await load('suggest.js');
        const Actions = await load('suggeststore.js');
        const stateDir = GLib.get_user_state_dir();
        const now = () => Math.floor(Date.now() / 1000);
        const events = () => {
            this.ad._usage?.flush();
            return Log.readEvents(stateDir, now()).events;
        };
        const last = () => events().at(-1);
        const presses = () => events().filter(e => e.e === 'toggle').length;
        const brief = e => JSON.stringify(e && [e.e, e.ids?.[0], e.screen, e.shown, e.rule]);
        const is = (e, ...want) => brief(e) === JSON.stringify(want);
        const forget = () => {
            this.ad._perMonitorSessionAppStates.clear();
            this.ad._perMonitorSessionWindowStates.clear();
            this.ad._perMonitorSessionWorkspaceStates.clear();
        };
        const settle = () => sleep(600);
        // Settings are changed from another process, as the settings window does:
        // the extension must hear keys it has never read itself.
        const external = (key, value) => {
            const [, , , status] = GLib.spawn_sync(null, ['gsettings', '--schemadir', dir.get_child('schemas').get_path(),
                'set', 'org.gnome.shell.extensions.adaptive-dock', key, `${value}`], null, GLib.SpawnFlags.SEARCH_PATH, null);
            if (status !== 0) throw new Error(`gsettings set ${key} failed`);
        };
        let revision = 0;
        const bump = key => external(key, ++revision);

        this.setOnlyPrimary(false);
        await sleep(500);
        const [k0, k1] = [ad._monitorKeyForIndex(0), ad._monitorKeyForIndex(1)];
        const secret = 'Private title 4711';
        const movie = await this.openOn('test.Movie', 0, 0, secret);
        const chrome = await this.openOn('test.Chrome', 1, 0, secret);
        this.writeAppRules({[k0]: {'test.Movie': 'hide'}});

        this.focus(movie);
        await settle();
        this.focus(chrome);
        await settle();
        ad._toggleApp();
        ad._toggleApp();
        await settle();
        forget();
        this._check('U0 off by default: nothing is recorded', ad._kb.get_boolean('usage-logging') === false &&
            ad._usage === null && !GLib.file_test(Log.usageDir(stateDir), GLib.FileTest.EXISTS));

        external('usage-logging', true);
        await settle();
        this._check('U1 turning it on records what has focus', is(last(), 'focus', 'test.Chrome', k1, true, undefined), brief(last()));
        this.focus(movie);
        await settle();
        this._check('U2 a focus change records app, screen, state and rule', is(last(), 'focus', 'test.Movie', k0, false, 'hide'), brief(last()));
        this.focus(chrome);
        await settle();
        ad._toggleApp();
        await settle();
        this._check('U3 an app press records the new state', is(last(), 'toggle', 'test.Chrome', k1, false, undefined), brief(last()));
        ad._toggleWorkspace();
        ad._toggleWorkspace();
        await settle();
        this._check('U4 the workspace shortcut changes the logged state but is not an app press',
            presses() === 1 && is(last(), 'focus', 'test.Chrome', k1, true, undefined), `${presses()} ${brief(last())}`);

        forget();
        this.writeAppRules({[k0]: {'test.Movie': 'hide'}, [k1]: {'test.Chrome': 'bypass'}});
        ad._toggleApp();
        await settle();
        this._check('U5 a press on a bypassed app is not recorded', presses() === 1);
        this.writeAppRules({[k0]: {'test.Movie': 'hide'}});

        ad._kb.set_boolean('persist-app-shortcut-state', true);
        this.focus(movie);
        await settle();
        ad._toggleApp();
        await settle();
        this._check('U6 a press that also saves the rule is logged under that rule',
            is(last(), 'toggle', 'test.Movie', k0, true, 'show'), brief(last()));
        ad._kb.set_boolean('persist-app-shortcut-state', false);
        forget();

        let raw = '';
        for (const e of events()) {
            const [, bytes] = GLib.file_get_contents(GLib.build_filenamev([Log.usageDir(stateDir), `${Log.dayName(e.t)}.jsonl`]));
            raw = new TextDecoder().decode(bytes);
        }
        const keys = new Set(raw.trim().split('\n').flatMap(l => Object.keys(JSON.parse(l))));
        this._check('U7 window titles never reach the log', raw.length > 0 && !raw.includes('Private') && !raw.includes('4711'));
        this._check('U7 and no field beyond the known ones',
            [...keys].every(k => ['t', 'e', 'ids', 'screen', 'shown', 'rule'].includes(k)), [...keys].join(','));

        const isPrimary = s => s === k0;
        const made = () => Engine.suggest(events(), {now: now() + 1, ruleFor: Actions.ruleReader(CFG, isPrimary),
            decisions: Actions.loadDecisions(stateDir), options: {...Engine.OPTIONS, minToggles: 1, minDays: 1}});
        const wanted = made().find(s => s.app === 'test.Chrome');
        this._check('U8 the engine reads the real log', wanted?.screen === k1 && wanted?.action === 'hide', JSON.stringify(made()));

        this.focus(chrome);
        await settle();
        const actions = new Actions.Decisions(stateDir, CFG, {isPrimary});
        actions.accept(wanted);
        bump('rules-revision');
        await settle();
        let docks = await this.snapshot();
        this._check('U9 Accept sets the rule and that dock follows at once', docks[1] === false, JSON.stringify(docks));
        this._check('U9 and it is not offered again', !made().some(s => s.app === 'test.Chrome'));
        actions.undo();
        bump('rules-revision');
        await settle();
        docks = await this.snapshot();
        this._check('U10 Undo takes the rule away and the dock shows again', docks[1] === true, JSON.stringify(docks));

        await Main.extensionManager.disableExtension(uuid);
        await sleep(800);
        const atDisable = Log.readEvents(stateDir, now()).events;
        this._check('U11 disabling (also the lock screen) ends the app\'s time', atDisable.at(-1)?.e === 'end', brief(atDisable.at(-1)));
        await Main.extensionManager.enableExtension(uuid);
        await sleep(2500);
        this.focus(movie);
        await settle();
        this._check('U11 and recording goes on after enabling', events().length > atDisable.length && last().ids?.[0] === 'test.Movie', brief(last()));

        Log.clear(stateDir);
        bump('usage-cleared');
        await settle();
        const after = events();
        this._check('U12 after Clear only what has focus now is there', after.length === 1 && after[0].ids[0] === 'test.Movie', `${after.length}`);

        external('usage-logging', false);
        await settle();
        const count = events().length;
        this.focus(chrome);
        await settle();
        this._check('U13 turned off, nothing more is recorded', this.ad._usage === null && events().length === count, `${count} ${events().length}`);

        this.ad._kb.set_boolean('per-monitor-isolation', false);
        await sleep(1200);
        this.ad._kb.set_boolean('usage-logging', true);
        forget();
        this.ad._sessionAppStates.clear();
        this.focus(chrome);
        await settle();
        this.ad._toggleApp();
        await settle();
        this._check('U14 isolation off: a press is logged for all screens',
            last()?.e === 'toggle' && last()?.screen === '*', brief(last()));
        this._note('END');
    }

    async _run() {
        await sleep(5000);
        const ad = this.ad;
        if (!ad) throw new Error('Adaptive Dock not running');
        const nMon = Main.layoutManager.monitors.length;
        this._note(`monitors=${nMon} primary=${Main.layoutManager.primaryIndex}`);
        this._check('T0 two screens and two docks', nMon === 2 && (await this.docks()).length === 2, `docks=${(await this.docks()).length}`);
        this._check('T0 bridge connected', ad._dockBridge?.available === true);
        this._check('T0 monitor names resolved', ad._monitorsResolved === true, JSON.stringify([...ad._hwConnectorToKey]));
        const k0 = ad._monitorKeyForIndex(0);
        const k1 = ad._monitorKeyForIndex(1);
        this._note(`keys ${k0} / ${k1}`);
        this._check('T0 no stray primary folder', !GLib.file_test(GLib.build_filenamev([CFG, 'dock-workspace-states', 'primary']), GLib.FileTest.EXISTS));

        const src = Gio.SettingsSchemaSource.new_from_directory(
            Main.extensionManager.lookup('dash-to-dock@micxgx.gmail.com').dir.get_child('schemas').get_path(),
            Gio.SettingsSchemaSource.get_default(), false);
        const dtdSettings = new Gio.Settings({settings_schema: src.lookup('org.gnome.shell.extensions.dash-to-dock', true)});
        const globalBefore = dtdSettings.get_boolean('intellihide');

        // ---- Mode: both screens switch ----
        this.setOnlyPrimary(false);
        await sleep(500);

        const movie = await this.openOn('test.Movie', 0, 0);
        const chrome = await this.openOn('test.Chrome', 1, 0);
        this.writeAppRules({[k0]: {'test.Movie': 'hide', 'test.Chrome': 'show'}, [k1]: {'test.Movie': 'hide', 'test.Chrome': 'show'}});

        this.focus(movie);
        await sleep(600);
        let s = await this.snapshot();
        this._check('T1 movie on laptop hides only the laptop dock', s[0] === false && s[1] === true, JSON.stringify(s));
        this.focus(chrome);
        await sleep(600);
        s = await this.snapshot();
        this._check('T1 focusing Chrome on tablet keeps laptop hidden', s[0] === false && s[1] === true, JSON.stringify(s));
        this._check('T1 global intellihide key untouched', dtdSettings.get_boolean('intellihide') === globalBefore);

        // Shortcut toggle on the tablet only flips the tablet
        ad._toggleApp();
        await sleep(400);
        s = await this.snapshot();
        this._check('T2 app shortcut on tablet flips tablet only', s[0] === false && s[1] === false, JSON.stringify(s));
        ad._toggleApp();
        await sleep(400);
        s = await this.snapshot();
        this._check('T2 second press restores tablet', s[0] === false && s[1] === true, JSON.stringify(s));

        // Window moves between screens
        chrome.move_to_monitor(0);
        await sleep(800);
        this.focus(movie);
        await sleep(600);
        s = await this.snapshot();
        this._note(`after moving Chrome to laptop: ${JSON.stringify(s)}`);
        this._check('T3 tablet with no windows falls back to its default (show)', s[1] === true, JSON.stringify(s));
        chrome.move_to_monitor(1);
        movie.move_to_monitor(1);
        await sleep(900);
        s = await this.snapshot();
        this._check('T3 moving Movie to tablet re-checks tablet without focus change', s[1] === false, JSON.stringify(s));
        movie.move_to_monitor(0);
        await sleep(900);

        // Tablet must not copy the laptop's workspace rule
        this.writeAppRules({});
        const other = await this.openOn('test.Other', 1, 0);
        const other0 = await this.openOn('test.Other0', 0, 0);
        this.legacyWsRule('Workspace 1', 'hide');
        this.wsRule(k0, 'Workspace 1', 'hide');
        this.focus(other0);
        await this.apply();
        s = await this.snapshot();
        this._check('T4 laptop workspace rule hides laptop only', s[0] === false && s[1] === true, JSON.stringify(s));

        // Per-screen default
        ad._kb.set_string('monitor-default-states', JSON.stringify({[k1]: 'hide'}));
        await sleep(500);
        s = await this.snapshot();
        this._check('T5 per-screen default hide applies to tablet', s[1] === false, JSON.stringify(s));
        ad._kb.set_string('monitor-default-states', '{}');
        await sleep(500);
        s = await this.snapshot();
        this._check('T5 tablet back to show (your pick)', s[1] === true, JSON.stringify(s));

        // Per-workspace rules on the tablet, both-switch mode
        this.wsRule(k0, 'Workspace 1', null);
        this.wsRule(k1, 'Workspace 2', 'hide');
        const w2a = await this.openOn('test.Ws2Laptop', 0, 1);
        const w2b = await this.openOn('test.Ws2Tablet', 1, 1);
        global.workspace_manager.get_workspace_by_index(1).activate(global.get_current_time());
        await sleep(400);
        this.focus(w2a);
        await sleep(700);
        s = await this.snapshot();
        this._check('T6 workspace 2: tablet follows its own workspace rule (hide)', s[1] === false, JSON.stringify(s));
        this._check('T6 workspace 2: tablet shows its workspace 2 window', w2b.get_workspace()?.index() === 1 && !w2b.is_on_all_workspaces());
        global.workspace_manager.get_workspace_by_index(0).activate(global.get_current_time());
        await sleep(400);
        this.focus(other0);
        await sleep(700);
        s = await this.snapshot();
        this._check('T6 back to workspace 1: tablet shows again', s[1] === true, JSON.stringify(s));

        // ---- Mode: only the laptop switches ----
        // T2 left a session override for Chrome on the tablet; clear session
        // memory so T7 checks the workspace rule, not that override.
        ad._perMonitorSessionAppStates?.clear();
        ad._perMonitorSessionWindowStates?.clear();
        ad._perMonitorSessionWorkspaceStates?.clear();
        this.setOnlyPrimary(true);
        await sleep(800);
        this._note(`T7 tablet top window: ${ad._topWindowOnMonitor(1)?.get_wm_class() ?? 'none'}`);
        this._check('T7 laptop-only mode: tablet windows on every workspace', other.is_on_all_workspaces() === true);
        this.wsRule(k1, 'All workspaces', 'hide');
        await this.apply();
        s = await this.snapshot();
        this._check('T7 laptop-only mode: tablet uses its All workspaces rule', s[1] === false, JSON.stringify(s));
        global.workspace_manager.get_workspace_by_index(1).activate(global.get_current_time());
        await sleep(400);
        await this.apply();
        s = await this.snapshot();
        this._check('T7 switching laptop workspace does not change tablet rule', s[1] === false, JSON.stringify(s));
        global.workspace_manager.get_workspace_by_index(0).activate(global.get_current_time());
        this.wsRule(k1, 'All workspaces', null);
        await sleep(400);

        // What the settings window does after editing a rule file: bump the
        // revision, with no focus change.
        await this.apply();
        this.wsRule(k1, 'All workspaces', 'hide');
        ad._kb.set_int('rules-revision', ad._kb.get_int('rules-revision') + 1);
        await sleep(600);
        s = await this.snapshot();
        this._check('T11 a rule saved by the settings window applies at once', s[1] === false, JSON.stringify(s));
        this.wsRule(k1, 'All workspaces', null);
        ad._kb.set_int('rules-revision', ad._kb.get_int('rules-revision') + 1);
        await sleep(600);
        s = await this.snapshot();
        this._check('T11 and removing it applies at once', s[1] === true, JSON.stringify(s));
        const seen = JSON.parse(this.read('dock-monitor-seen.json') ?? '{}').screens ?? {};
        this._check('T12 connected screens are recorded as seen', !!seen[k0]?.lastSeen && !!seen[k1]?.lastSeen, JSON.stringify(seen));

        // ---- Disconnect / reconnect (UScreen drop), both modes ----
        for (const onlyPrimary of [false, true]) {
            this.setOnlyPrimary(onlyPrimary);
            await sleep(600);
            this.writeAppRules({[k0]: {'test.Movie': 'hide'}, [k1]: {'test.Chrome': 'show', 'test.Other': 'show'}});
            const tabletWins = global.display.list_all_windows().filter(w => w.get_monitor() === 1 && !w.skip_taskbar);
            const before = tabletWins.map(w => `${w.get_wm_class()}@ws${w.is_on_all_workspaces() ? '*' : w.get_workspace()?.index()}`);
            await this.setSecondScreen(false);
            const n1 = Main.layoutManager.monitors.length;
            const after = tabletWins.map(w => `${w.get_wm_class()}@m${w.get_monitor()}:ws${w.is_on_all_workspaces() ? '*' : w.get_workspace()?.index()}`);
            this._note(`mode onlyPrimary=${onlyPrimary} drop: before ${before.join(',')} after ${after.join(',')}`);
            this._check(`T8 (${onlyPrimary ? 'laptop-only' : 'both switch'}) drop leaves one screen and one dock`, n1 === 1 && (await this.docks()).length === 1, `monitors=${n1}`);
            this.focus(movie);
            await sleep(500);
            s = await this.snapshot();
            this._check(`T8 (${onlyPrimary ? 'laptop-only' : 'both switch'}) laptop rule still works after drop`, s[0] === false, JSON.stringify(s));
            await this.setSecondScreen(true);
            await sleep(1000);
            const keyAgain = ad._monitorKeyForIndex(1);
            for (const w of tabletWins) w.move_to_monitor(1);
            await sleep(900);
            this.focus(movie);
            await sleep(700);
            s = await this.snapshot();
            this._check(`T8 (${onlyPrimary ? 'laptop-only' : 'both switch'}) reconnect keeps tablet name and rules`, keyAgain === k1 && s[0] === false && s[1] === true && (await this.docks()).length === 2, `key=${keyAgain} ${JSON.stringify(s)}`);
        }

        // Rapid drop/reconnect storm (UScreen did ~18 cycles in 30 min)
        for (let i = 0; i < 5; i++) {
            await this.setSecondScreen(false);
            await this.setSecondScreen(true);
        }
        await sleep(1500);
        this._check('T9 five quick drop/reconnect cycles: still two docks and bridge OK', (await this.docks()).length === 2 && ad._dockBridge.available);

        // Without the per-screen bridge one setting drives every dock, decided by
        // the focused screen: moving focus to another screen must update it.
        const bridge = ad._dockBridge;
        bridge.clearAll();
        ad._dockBridge = {available: false, set: () => false, state: () => undefined,
            clearAll() {}, prune() {}, load() {}, destroy() {}};
        this.setOnlyPrimary(false);
        await sleep(600);
        ad._perMonitorSessionAppStates?.clear();
        ad._perMonitorSessionWorkspaceStates?.clear();
        this.writeAppRules({[k0]: {'test.Movie': 'hide'}, [k1]: {'test.Chrome': 'show'}});
        const active = global.workspace_manager.get_active_workspace_index();
        for (const [w, m] of [[movie, 0], [chrome, 1]]) {
            w.change_workspace_by_index(active, false);
            w.move_to_monitor(m);
        }
        await sleep(600);
        // Make both the top window of their screen first, so that from here on
        // only the focus moves.
        this.focus(chrome);
        await sleep(600);
        this.focus(movie);
        await sleep(600);
        ad._apply(true);
        const one = () => dtdSettings.get_boolean('intellihide');
        this._check('T13 one setting: focus on the screen with a hide rule hides', one() === false);
        this.focus(chrome);
        await sleep(600);
        this._check('T13 one setting: moving focus to the other screen shows', one() === true);
        this.focus(movie);
        await sleep(600);
        this._check('T13 one setting: and moving it back hides again', one() === false);
        ad._dockBridge = bridge;
        ad._apply(true);

        // Disable gives docks back to Dash to Dock
        const ext = Main.extensionManager.lookup('adaptive-dock@harsh.patel');
        await Main.extensionManager.disableExtension(ext.uuid);
        await sleep(800);
        const docks = await this.docks();
        const own = docks.some(d => Object.prototype.hasOwnProperty.call(d, '_updateVisibilityMode'));
        const g = dtdSettings.get_boolean('intellihide');
        this._check('T10 disabling Adaptive Dock removes its hooks', !own);
        this._check('T10 docks follow the global setting again', docks.every(d => d._intellihideIsEnabled === g), `global=${g} docks=${JSON.stringify(docks.map(d => d._intellihideIsEnabled))}`);
        await Main.extensionManager.enableExtension(ext.uuid);
        await sleep(1500);
        this._check('T10 re-enable reconnects the bridge', this.ad?._dockBridge?.available === true);
        this._note('END');
    }
}
