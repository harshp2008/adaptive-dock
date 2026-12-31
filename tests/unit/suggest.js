// Unit tests for suggest.js, with made-up apps and a made-up clock.

import GLib from 'gi://GLib';
import * as Engine from '../../extension/adaptive-dock@harsh.patel/suggest.js';
import {test, eq, run} from './harness.js';

const NOW = GLib.DateTime.new_local(2026, 6, 20, 12, 0, 0).to_unix();
const DAY = 86400;
const L = 'eDP-1';
const T = 'USC-UScreen';

// A press `ago` days back, `at` seconds after noon.
const press = (app, shown, ago, at = 0, extra = {}) =>
    ({t: NOW - ago * DAY + at, e: 'toggle', ids: [app], screen: L, shown, ...extra});
const focus = (app, shown, ago, at = 0, extra = {}) =>
    ({t: NOW - ago * DAY + at, e: 'focus', ids: [app], screen: L, shown, ...extra});
const end = (ago, at = 0) => ({t: NOW - ago * DAY + at, e: 'end'});
const sorted = events => [...events].sort((a, b) => a.t - b.t);

// Presses of one kind, spread over the given days: [[daysAgo, count], ...].
const presses = (app, shown, plan, extra = {}) => plan.flatMap(([ago, count]) =>
    Array.from({length: count}, (_v, i) => press(app, shown, ago, i * 600, extra)));
const HABIT = [[3, 2], [2, 2], [1, 1]]; // five presses on three days

const rules = map => (screen, ids) => map[`${screen}/${ids[0]}`] ?? 'none';
const suggest = (events, args = {}) => Engine.suggest(sorted(events), {now: NOW + DAY / 2, ruleFor: rules({}), ...args});
const brief = list => list.map(s => `${s.screen} ${s.app} ${s.action} ${s.reason}`);

test('habit: five presses on three days, all one way', () => {
    const [s, ...rest] = suggest(presses('test.A', false, HABIT));
    eq(rest, []);
    eq([s.screen, s.app, s.action, s.reason, s.current, s.toHide, s.toShow, s.days], [L, 'test.A', 'hide', 'habit', 'none', 5, 0, 3]);
    eq(s.id, Engine.suggestionId(L, 'test.A', 'hide'));
});
test('habit: showing works the same way', () => {
    eq(brief(suggest(presses('test.A', true, HABIT))), ['eDP-1 test.A show habit']);
});
test('enough presses: four is not enough', () => {
    eq(suggest(presses('test.A', false, [[3, 2], [2, 1], [1, 1]])), []);
});
test('enough days: any number of presses on two days is not enough', () => {
    eq(suggest(presses('test.A', false, [[2, 6], [1, 6]])), []);
});
test('same direction: 70% is enough, less is not', () => {
    const mix = (hide, show) => [
        ...presses('test.A', false, [[3, hide - 4], [2, 2], [1, 2]]),
        ...Array.from({length: show}, (_v, i) => press('test.A', true, 1, 10000 + i * 600)),
    ];
    eq(brief(suggest(mix(7, 3))), ['eDP-1 test.A hide habit']);
    eq(suggest(mix(6, 3)), []);
});
test('bursts: pressing twice within seconds counts for nothing', () => {
    const peeks = HABIT.flatMap(([ago, n]) => Array.from({length: n}, (_v, i) =>
        [press('test.A', true, ago, i * 600), press('test.A', false, ago, i * 600 + 8)]).flat());
    eq(suggest(peeks), []);
});
test('bursts: an odd number of quick presses counts once', () => {
    eq(Engine.collapseBursts([
        {t: 0, shown: false}, {t: 5, shown: true}, {t: 10, shown: false},
        {t: 100, shown: true},
        {t: 200, shown: false}, {t: 215, shown: true}, {t: 231, shown: false},
    ]).map(t => [t.t, t.shown]), [[10, false], [100, true], [231, false]]);
});
test('screens: each screen is judged on its own presses', () => {
    const events = [...presses('test.A', false, HABIT), ...presses('test.A', true, HABIT, {screen: T})];
    eq(brief(suggest(events)), ['eDP-1 test.A hide habit', 'USC-UScreen test.A show habit']);
    eq(suggest([...presses('test.A', false, [[3, 1], [2, 1], [1, 1]]),
        ...presses('test.A', false, [[3, 1], [2, 1], [1, 1]], {screen: T})]), []);
});
test('rule: nothing when the rule already does that', () => {
    eq(suggest(presses('test.A', false, HABIT, {rule: 'hide'}), {ruleFor: rules({'eDP-1/test.A': 'hide'})}), []);
});
test('rule: overriding it again and again suggests changing it', () => {
    eq(brief(suggest(presses('test.A', false, HABIT, {rule: 'show'}), {ruleFor: rules({'eDP-1/test.A': 'show'})})),
        ['eDP-1 test.A hide override']);
});
test('rule: presses made under an older rule are not counted', () => {
    // The rule was show while these were made; it has since been removed, or changed.
    eq(suggest(presses('test.A', false, HABIT, {rule: 'show'})), []);
    eq(suggest(presses('test.A', false, HABIT), {ruleFor: rules({'eDP-1/test.A': 'show'})}), []);
});
test('rule: a bypassed app is left alone', () => {
    eq(suggest(presses('test.A', false, HABIT, {rule: 'bypass'}), {ruleFor: rules({'eDP-1/test.A': 'bypass'})}), []);
});
test('rule: it is asked with the ids of the latest event', () => {
    let asked = null;
    suggest([...presses('test.A', false, HABIT), focus('test.A', false, 0, 0, {ids: ['test.A', 'testa']})],
        {ruleFor: (_screen, ids) => {
            asked = ids;
            return 'none';
        }});
    eq(asked, ['test.A', 'testa']);
});
test('decisions: dismissed stays away, the opposite can still be offered', () => {
    const dismissed = {[Engine.suggestionId(L, 'test.A', 'hide')]: NOW - DAY};
    eq(suggest(presses('test.A', false, HABIT), {decisions: {dismissed}}), []);
    eq(brief(suggest(presses('test.A', true, HABIT), {decisions: {dismissed}})), ['eDP-1 test.A show habit']);
});
test('decisions: not now hides it until the time is up', () => {
    const id = Engine.suggestionId(L, 'test.A', 'hide');
    const events = presses('test.A', false, HABIT);
    eq(suggest(events, {decisions: {snoozed: {[id]: NOW + DAY}}}), []);
    eq(brief(suggest(events, {decisions: {snoozed: {[id]: NOW}}})), ['eDP-1 test.A hide habit']);
});
test('decisions: presses from before the last decision are not counted again', () => {
    const handled = {[Engine.pairId(L, 'test.A')]: NOW - 2 * DAY + 3600};
    eq(suggest(presses('test.A', false, HABIT), {decisions: {handled}}), []);
});
test('isolation off: the screens are added together', () => {
    const events = [...presses('test.A', false, [[3, 1], [2, 1], [1, 1]]),
        ...presses('test.A', false, [[2, 1], [1, 1]], {screen: T}).map(e => ({...e, t: e.t + 3600}))];
    eq(brief(suggest(events, {isolated: false, ruleFor: rules({})})), ['* test.A hide habit']);
});
test('isolation on: presses logged with isolation off name no screen', () => {
    eq(suggest(presses('test.A', false, HABIT, {screen: '*'})), []);
});
test('order: the most pressed app first', () => {
    const events = [...presses('test.Few', false, HABIT), ...presses('test.Many', false, [[3, 3], [2, 3], [1, 3]])];
    eq(suggest(events).map(s => s.app), ['test.Many', 'test.Few']);
});
test('wishes: offered per screen without any history', () => {
    eq(brief(suggest([], {wishes: [{app: 'test.W', action: 'hide'}], screens: [L, T]})),
        ['eDP-1 test.W hide wish', 'USC-UScreen test.W hide wish']);
    eq(brief(suggest([], {wishes: [{app: 'test.W', action: 'hide'}], isolated: false})), ['* test.W hide wish']);
});
test('wishes: not offered where the rule is set, bypassed, or already decided', () => {
    const wishes = [{app: 'test.W', action: 'hide'}];
    const screens = [L, T];
    eq(brief(suggest([], {wishes, screens, ruleFor: rules({'eDP-1/test.W': 'hide', 'USC-UScreen/test.W': 'bypass'})})), []);
    eq(brief(suggest([], {wishes, screens, decisions: {
        handled: {[Engine.pairId(L, 'test.W')]: NOW},
        dismissed: {[Engine.suggestionId(T, 'test.W', 'hide')]: NOW},
    }})), []);
});
test('wishes: what is done now wins over what was asked for', () => {
    const wishes = [{app: 'test.W', action: 'hide'}];
    eq(brief(suggest(presses('test.W', true, HABIT), {wishes, screens: [L]})), ['eDP-1 test.W show habit']);
    eq(brief(suggest(presses('test.W', false, HABIT), {wishes, screens: [L]})), ['eDP-1 test.W hide habit']);
    // Dismissing the habit does not bring the opposite wish back.
    const dismissed = {[Engine.suggestionId(L, 'test.W', 'show')]: NOW};
    eq(brief(suggest(presses('test.W', true, HABIT), {wishes, screens: [L], decisions: {dismissed}})), []);
});
test('totals: time used and time hidden per app and screen', () => {
    const events = [
        focus('test.A', true, 1, 0),
        press('test.A', false, 1, 100),
        focus('test.B', true, 1, 160),
        end(1, 200),
        focus('test.A', false, 1, 1000, {screen: T}),
        end(1, 1030),
    ];
    const out = [...Engine.summarize(events).values()]
        .map(g => [g.screen, g.app, g.seconds, g.hiddenSeconds, g.toHide, g.toShow, g.days.size]);
    eq(out, [[L, 'test.A', 160, 60, 1, 0, 1], [L, 'test.B', 40, 0, 0, 0, 1], [T, 'test.A', 30, 30, 0, 0, 1]]);
});
test('totals: a long silence counts as half an hour, the open end not at all', () => {
    const events = [focus('test.A', true, 1, 0), focus('test.B', true, 1, 7200)];
    eq([...Engine.summarize(events).values()].map(g => g.seconds), [1800, 0]);
});
test('totals: a clock set back never takes time away', () => {
    const events = [focus('test.A', true, 1, 100), focus('test.B', true, 1, 0), end(1, 10)];
    eq([...Engine.summarize(events).values()].map(g => g.seconds), [0, 10]);
});
test('nothing: no events, no wishes', () => {
    eq(suggest([]), []);
});

run();
