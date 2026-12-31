// What the person decided about the suggestions, and the Accept, Dismiss and
// Not now steps with undo and redo. No Shell or GTK imports, so tests/unit can
// run it with plain gjs.
//
// Each step is something the person did by hand, with nothing automatic after
// it, so one Undo reverts exactly one step. Undo never replaces a rule that was
// changed somewhere else since, and a "Not now" whose days are over cannot be
// taken back or put back: the caller is told, and says so.

import GLib from 'gi://GLib';
import * as Store from './screenstore.js';
import {pairId, ALL_SCREENS} from './suggest.js';
import {isValidName} from './usagelog.js';

export const SNOOZE_DAYS = 7;

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

export function decisionsPath(stateDir) {
    return GLib.build_filenamev([stateDir, 'adaptive-dock', 'suggestions.json']);
}

export function wishesPath(configDir) {
    return GLib.build_filenamev([configDir, 'dock-suggestion-wishes.json']);
}

// Only {name: time} maps survive; anything else is treated as not there.
export function loadDecisions(stateDir) {
    const {value} = Store.readJson(decisionsPath(stateDir));
    const map = key => Object.fromEntries(Object.entries(isObject(value?.[key]) ? value[key] : {})
        .filter(([_id, t]) => Number.isFinite(t)));
    return {dismissed: map('dismissed'), snoozed: map('snoozed'), handled: map('handled')};
}

export function saveDecisions(stateDir, decisions) {
    const path = decisionsPath(stateDir);
    if (Store.readJson(path).corrupt) Store.setAside(path);
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700);
    Store.writeText(path, JSON.stringify({version: 1, ...decisions}, null, 2));
}

// Rules the person has asked for but not set: {"apps": {"<app id>": "hide"}}.
export function loadWishes(configDir) {
    const apps = Store.readJson(wishesPath(configDir)).value?.apps;
    if (!isObject(apps)) return [];
    return Object.entries(apps)
        .filter(([app, action]) => isValidName(app) && (action === 'show' || action === 'hide'))
        .map(([app, action]) => ({app, action}));
}

// The app rules that apply on a screen (every screen for ALL_SCREENS).
export function readRules(configDir, screen, isPrimary) {
    if (screen === ALL_SCREENS) return Store.readApps(configDir);
    return Store.readMonitorApps(configDir, screen, isPrimary);
}

// As the dock sees it: anything but show, hide or bypass is no rule.
export function ruleReader(configDir, isPrimary = () => false) {
    return (screen, ids) => {
        const rule = Store.resolveApp(readRules(configDir, screen, isPrimary(screen)), ids);
        return ['show', 'hide', 'bypass'].includes(rule) ? rule : 'none';
    };
}

function exactRule(configDir, screen, app, isPrimary) {
    const rules = readRules(configDir, screen, isPrimary);
    return Object.hasOwn(rules, app) ? rules[app] : null;
}

function writeRule(configDir, screen, app, value, isPrimary) {
    if (screen !== ALL_SCREENS) {
        Store.setMonitorApp(configDir, screen, app, value, isPrimary);
        return;
    }
    const path = Store.paths(configDir).apps;
    if (Store.readJson(path).corrupt) Store.setAside(path);
    const rules = Store.readApps(configDir);
    if (value === null) delete rules[app];
    else rules[app] = value;
    Store.writeText(path, JSON.stringify(rules, null, 2));
}

function put(map, key, value) {
    if (value === null) delete map[key];
    else map[key] = value;
}

// The history lasts as long as the object (the settings window).
export class Decisions {
    constructor(stateDir, configDir, {now = () => Math.floor(Date.now() / 1000), isPrimary = () => false,
        snoozeDays = SNOOZE_DAYS} = {}) {
        this._stateDir = stateDir;
        this._configDir = configDir;
        this._now = now;
        this._isPrimary = isPrimary;
        this._snoozeDays = snoozeDays;
        this._undo = [];
        this._redo = [];
    }

    get canUndo() {
        return this._undo.length > 0;
    }

    get canRedo() {
        return this._redo.length > 0;
    }

    load() {
        return loadDecisions(this._stateDir);
    }

    _change(fn) {
        const decisions = this.load();
        fn(decisions);
        saveDecisions(this._stateDir, decisions);
    }

    _push(step) {
        this._undo.push(step);
        this._redo = [];
        return step;
    }

    // Set the suggested rule.
    accept({screen, app, action}) {
        const isPrimary = this._isPrimary(screen);
        const before = exactRule(this._configDir, screen, app, isPrimary);
        const pair = pairId(screen, app);
        const at = this._now();
        writeRule(this._configDir, screen, app, action, isPrimary);
        let handledBefore = null;
        this._change(d => {
            handledBefore = d.handled[pair] ?? null;
            d.handled[pair] = at;
        });
        return this._push({kind: 'accept', screen, app, action, before, handledBefore, at, isPrimary});
    }

    // Never offer this rule for this app on this screen again.
    dismiss({id, screen, app, action}) {
        const at = this._now();
        let before = null;
        this._change(d => {
            before = d.dismissed[id] ?? null;
            d.dismissed[id] = at;
        });
        return this._push({kind: 'dismiss', id, screen, app, action, before, at});
    }

    // Not now: offer it again after snoozeDays.
    snooze({id, screen, app, action}) {
        const until = this._now() + this._snoozeDays * 86400;
        let before = null;
        this._change(d => {
            before = d.snoozed[id] ?? null;
            d.snoozed[id] = until;
        });
        return this._push({kind: 'snooze', id, screen, app, action, before, until});
    }

    // Let everything dismissed be offered again.
    restoreDismissed() {
        let removed = {};
        this._change(d => {
            removed = d.dismissed;
            d.dismissed = {};
        });
        if (Object.keys(removed).length === 0) return null;
        return this._push({kind: 'restore', removed});
    }

    // Returns the step with, when a part could not be done, keptRule (the rule
    // was changed since, and stays) or expired (that time is already over).
    undo() {
        const step = this._undo.pop();
        if (!step) return null;
        const result = {...step};
        if (step.kind === 'accept') {
            if (exactRule(this._configDir, step.screen, step.app, step.isPrimary) === step.action)
                writeRule(this._configDir, step.screen, step.app, step.before, step.isPrimary);
            else
                result.keptRule = true;
            this._change(d => put(d.handled, pairId(step.screen, step.app), step.handledBefore));
        } else if (step.kind === 'dismiss') {
            this._change(d => put(d.dismissed, step.id, step.before));
        } else if (step.kind === 'snooze') {
            if (step.until <= this._now()) {
                result.expired = true;
                return result;
            }
            this._change(d => put(d.snoozed, step.id, step.before));
        } else {
            // Anything dismissed since keeps its newer date.
            this._change(d => (d.dismissed = {...step.removed, ...d.dismissed}));
        }
        this._redo.push(step);
        return result;
    }

    redo() {
        const step = this._redo.pop();
        if (!step) return null;
        const result = {...step};
        if (step.kind === 'accept') {
            if (exactRule(this._configDir, step.screen, step.app, step.isPrimary) !== step.before) {
                result.keptRule = true;
                return result;
            }
            writeRule(this._configDir, step.screen, step.app, step.action, step.isPrimary);
            this._change(d => (d.handled[pairId(step.screen, step.app)] = step.at));
        } else if (step.kind === 'dismiss') {
            this._change(d => (d.dismissed[step.id] = step.at));
        } else if (step.kind === 'snooze') {
            if (step.until <= this._now()) {
                result.expired = true;
                return result;
            }
            this._change(d => (d.snoozed[step.id] = step.until));
        } else {
            this._change(d => {
                for (const id of Object.keys(step.removed)) delete d.dismissed[id];
            });
        }
        this._undo.push(step);
        return result;
    }
}
