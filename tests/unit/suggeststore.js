// Unit tests for suggeststore.js (Accept, Dismiss, Not now, undo and redo) and
// for the app-rule matching it shares with the extension.

import GLib from 'gi://GLib';
import * as Actions from '../../extension/adaptive-dock@harsh.patel/suggeststore.js';
import * as Engine from '../../extension/adaptive-dock@harsh.patel/suggest.js';
import * as Store from '../../extension/adaptive-dock@harsh.patel/screenstore.js';
import {test, freshDir, eq, run} from './harness.js';

const NOW = GLib.DateTime.new_local(2026, 6, 20, 12, 0, 0).to_unix();
const DAY = 86400;
const L = 'eDP-1';
const T = 'USC-UScreen';

const sug = (screen, app, action) => ({id: Engine.suggestionId(screen, app, action), screen, app, action});
// Folders, a movable clock and a Decisions object on them.
const setup = () => {
    const state = freshDir('state');
    const config = freshDir('config');
    const clock = {t: NOW};
    const make = () => new Actions.Decisions(state, config, {now: () => clock.t, isPrimary: s => s === L});
    return {state, config, clock, act: make(), make};
};
const rules = (config, screen) => Actions.readRules(config, screen, screen === L);
const writeFile = (path, text) => Store.writeText(path, text);
const set = (config, screen, app, value) => Store.setMonitorApp(config, screen, app, value, screen === L);

test('match: exact first, then the same substring match the dock uses', () => {
    const dict = {firefox: 'hide', 'org.gnome.Nautilus': 'show'};
    eq(Store.resolveApp(dict, ['org.gnome.Nautilus']), 'show');
    eq(Store.resolveApp(dict, ['org.mozilla.firefox', 'x']), 'hide');
    eq(Store.resolveApp(dict, ['test.other']), 'none');
    eq(Store.resolveApp(dict, []), 'none');
    eq(Store.resolveApp({}, ['constructor']), 'none');
});
test('rules: a value the dock ignores counts as no rule', () => {
    const {config} = setup();
    set(config, L, 'test.A', 'true');
    set(config, L, 'test.B', 'bypass');
    const ruleFor = Actions.ruleReader(config, s => s === L);
    eq([ruleFor(L, ['test.A']), ruleFor(L, ['test.B']), ruleFor(T, ['test.B'])], ['none', 'bypass', 'none']);
});
test('accept: sets the rule for that app on that screen only', () => {
    const {config, act} = setup();
    set(config, L, 'test.B', 'show');
    act.accept(sug(T, 'test.A', 'hide'));
    eq(rules(config, T), {'test.A': 'hide'});
    eq(rules(config, L), {'test.B': 'show'});
});
test('accept: with isolation off it sets the single rule file', () => {
    const {config, act} = setup();
    act.accept(sug('*', 'test.A', 'hide'));
    eq(Store.readApps(config), {'test.A': 'hide'});
    act.undo();
    eq(Store.readApps(config), {});
});
test('accept: presses from before it are marked as dealt with', () => {
    const {act} = setup();
    act.accept(sug(L, 'test.A', 'hide'));
    eq(act.load().handled, {[Engine.pairId(L, 'test.A')]: NOW});
});
test('accept: undo puts the old rule back, redo sets it again', () => {
    const {config, act} = setup();
    set(config, L, 'test.A', 'show');
    act.accept(sug(L, 'test.A', 'hide'));
    const back = act.undo();
    eq([back.kind, back.keptRule ?? false, rules(config, L), act.load().handled], ['accept', false, {'test.A': 'show'}, {}]);
    act.redo();
    eq([rules(config, L), Object.keys(act.load().handled).length, act.canUndo, act.canRedo],
        [{'test.A': 'hide'}, 1, true, false]);
});
test('accept: undo removes a rule that did not exist', () => {
    const {config, act} = setup();
    act.accept(sug(L, 'test.A', 'hide'));
    act.undo();
    eq(rules(config, L), {});
});
test('accept: undo keeps a rule changed since, and says so', () => {
    const {config, act} = setup();
    act.accept(sug(L, 'test.A', 'hide'));
    set(config, L, 'test.A', 'bypass');
    const res = act.undo();
    eq([res.keptRule, rules(config, L), act.load().handled], [true, {'test.A': 'bypass'}, {}]);
});
test('accept: redo keeps a rule changed since the undo, and says so', () => {
    const {config, act} = setup();
    act.accept(sug(L, 'test.A', 'hide'));
    act.undo();
    set(config, L, 'test.A', 'bypass');
    const res = act.redo();
    eq([res.keptRule, rules(config, L), act.canUndo, act.canRedo], [true, {'test.A': 'bypass'}, false, false]);
});
test('dismiss: undo and redo', () => {
    const {act} = setup();
    const s = sug(L, 'test.A', 'hide');
    act.dismiss(s);
    eq(act.load().dismissed, {[s.id]: NOW});
    act.undo();
    eq(act.load().dismissed, {});
    act.redo();
    eq(act.load().dismissed, {[s.id]: NOW});
});
test('not now: seven days, undo and redo', () => {
    const {act, clock} = setup();
    const s = sug(L, 'test.A', 'hide');
    act.snooze(s);
    eq(act.load().snoozed, {[s.id]: NOW + 7 * DAY});
    clock.t += DAY;
    act.undo();
    eq(act.load().snoozed, {});
    act.redo();
    eq(act.load().snoozed, {[s.id]: NOW + 7 * DAY}, 'redo keeps the original end');
});
test('not now: once the days are over there is nothing to undo, and it says so', () => {
    const {act, clock} = setup();
    act.snooze(sug(L, 'test.A', 'hide'));
    clock.t += 7 * DAY;
    const res = act.undo();
    eq([res.expired, act.canUndo, act.canRedo], [true, false, false]);
});
test('not now: redo after the days are over does nothing, and says so', () => {
    const {act, clock} = setup();
    act.snooze(sug(L, 'test.A', 'hide'));
    act.undo();
    clock.t += 8 * DAY;
    const res = act.redo();
    eq([res.expired, act.load().snoozed, act.canUndo], [true, {}, false]);
});
test('steps: each action is one step, undone newest first', () => {
    const {config, act} = setup();
    act.accept(sug(L, 'test.A', 'hide'));
    act.dismiss(sug(L, 'test.B', 'hide'));
    act.snooze(sug(T, 'test.C', 'show'));
    eq([act.undo().kind, act.undo().kind, act.undo().kind, act.undo()], ['snooze', 'dismiss', 'accept', null]);
    eq([rules(config, L), act.load()], [{}, {dismissed: {}, snoozed: {}, handled: {}}]);
    eq([act.redo().kind, act.redo().kind, act.redo().kind, act.redo()], ['accept', 'dismiss', 'snooze', null]);
    eq(rules(config, L), {'test.A': 'hide'});
});
test('steps: a new action clears what could be redone', () => {
    const {act} = setup();
    act.dismiss(sug(L, 'test.A', 'hide'));
    act.undo();
    act.dismiss(sug(L, 'test.B', 'hide'));
    eq(act.canRedo, false);
});
test('restore dismissed: one step, with undo and redo', () => {
    const {act, clock} = setup();
    const a = sug(L, 'test.A', 'hide');
    const b = sug(L, 'test.B', 'hide');
    eq(act.restoreDismissed(), null);
    act.dismiss(a);
    act.restoreDismissed();
    eq(act.load().dismissed, {});
    clock.t += 5;
    act.undo();
    eq(act.load().dismissed, {[a.id]: NOW});
    act.redo();
    eq(act.load().dismissed, {});
    act.dismiss(b);
    act.undo(); // the dismiss
    act.undo(); // the restore: a comes back, nothing else is lost
    eq(Object.keys(act.load().dismissed), [a.id]);
});
test('saved: a second window reads the same decisions', () => {
    const {act, make} = setup();
    act.dismiss(sug(L, 'test.A', 'hide'));
    eq(Object.keys(make().load().dismissed).length, 1);
    eq(make().canUndo, false);
});
test('corrupt: a broken decision file reads as empty and is set aside, not lost', () => {
    const {state, act} = setup();
    const path = Actions.decisionsPath(state);
    writeFile(path, '{"dismissed":');
    eq(act.load(), {dismissed: {}, snoozed: {}, handled: {}});
    act.dismiss(sug(L, 'test.A', 'hide'));
    eq(Store.readText(`${path}.corrupt`), '{"dismissed":');
    eq(Object.keys(act.load().dismissed).length, 1);
});
test('corrupt: wrong types in the decision file are ignored', () => {
    const {state, act} = setup();
    writeFile(Actions.decisionsPath(state), '{"dismissed":["x"],"snoozed":{"a":"soon","b":5},"handled":7}');
    eq(act.load(), {dismissed: {}, snoozed: {b: 5}, handled: {}});
});
test('corrupt: a broken rule file is set aside before a rule is written', () => {
    const {config, act} = setup();
    writeFile(Store.paths(config).apps, '{nope');
    act.accept(sug('*', 'test.A', 'hide'));
    eq([Store.readApps(config), Store.readText(`${Store.paths(config).apps}.corrupt`)], [{'test.A': 'hide'}, '{nope']);
});
test('wishes: read from their own file, bad entries dropped', () => {
    const {config} = setup();
    eq(Actions.loadWishes(config), []);
    writeFile(Actions.wishesPath(config), '{"apps": {"test.A": "hide", "test.B": "maybe", "a/b": "hide", "test.C": "show"}}');
    eq(Actions.loadWishes(config), [{app: 'test.A', action: 'hide'}, {app: 'test.C', action: 'show'}]);
    writeFile(Actions.wishesPath(config), '[1]');
    eq(Actions.loadWishes(config), []);
});
test('wishes: accepted, then offered again only after undo', () => {
    const {config, act} = setup();
    writeFile(Actions.wishesPath(config), '{"apps": {"test.A": "hide"}}');
    const offered = () => Engine.suggest([], {now: NOW, ruleFor: Actions.ruleReader(config, s => s === L),
        decisions: act.load(), wishes: Actions.loadWishes(config), screens: [L]});
    eq(offered().map(s => s.app), ['test.A']);
    act.accept(offered()[0]);
    eq(offered(), []);
    act.undo();
    eq(offered().length, 1);
});

run();
