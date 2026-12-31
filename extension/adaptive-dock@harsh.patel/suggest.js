// Turns the usage log into hide/show suggestions and per-app totals. Pure: it
// reads nothing and writes nothing, so every case can be tested with made-up
// events. Design: docs/05-experiments/experiment-06, section 5.
//
// The signal is the app shortcut. Time with the dock hidden mostly repeats the
// rule already in force, so it is only reported, never used to suggest.

import GLib from 'gi://GLib';

export const OPTIONS = {
    minToggles: 5,          // presses that must be counted
    minDays: 3,             // on at least this many different days
    share: 0.7,             // this much of them in the same direction
    burstSeconds: 15,       // presses this close together count once
    maxIntervalSeconds: 1800, // a longer stretch of one app counts as this (idle)
};

// Screen name used when one set of rules drives every screen.
export const ALL_SCREENS = '*';

export const pairId = (screen, app) => JSON.stringify([screen, app]);
export const suggestionId = (screen, app, action) => JSON.stringify([screen, app, action]);

const dayOf = t => GLib.DateTime.new_from_unix_local(t).format('%Y-%m-%d');

// One entry per screen and app: totals, the toggles, and the latest app ids.
// With isolated false the screens are added together.
export function summarize(events, {isolated = true, options = OPTIONS} = {}) {
    const groups = new Map();
    const groupFor = event => {
        const screen = isolated ? event.screen : ALL_SCREENS;
        // Logged while isolation was off: it says nothing about one screen.
        if (screen === ALL_SCREENS && isolated) return null;
        const app = event.ids[0];
        const id = pairId(screen, app);
        let group = groups.get(id);
        if (!group) {
            group = {screen, app, ids: event.ids, seconds: 0, hiddenSeconds: 0, toHide: 0, toShow: 0,
                toggles: [], days: new Set(), lastUsed: 0};
            groups.set(id, group);
        }
        return group;
    };

    let open = null; // {group, t, shown} of the app that has focus
    for (const event of events) {
        if (open?.group) {
            const spent = Math.min(Math.max(0, event.t - open.t), options.maxIntervalSeconds);
            open.group.seconds += spent;
            if (!open.shown) open.group.hiddenSeconds += spent;
        }
        open = null;
        if (event.e === 'end') continue;
        const group = groupFor(event);
        if (!group) continue;
        group.ids = event.ids;
        group.lastUsed = event.t;
        group.days.add(dayOf(event.t));
        if (event.e === 'toggle') {
            group.toggles.push({t: event.t, shown: event.shown, rule: event.rule ?? 'none'});
            if (event.shown) group.toShow++;
            else group.toHide++;
        }
        open = {group, t: event.t, shown: event.shown};
    }
    return groups;
}

// Presses close together are one decision: the last state if it differs from
// the one before the first press, nothing if the person ended where they began
// (a peek, or a slip).
export function collapseBursts(toggles, burstSeconds = OPTIONS.burstSeconds) {
    const out = [];
    let burst = [];
    const close = () => {
        if (burst.length === 0) return;
        const first = burst[0];
        const last = burst[burst.length - 1];
        if (first.shown === last.shown) out.push({...last});
        burst = [];
    };
    for (const toggle of toggles) {
        if (burst.length > 0 && toggle.t - burst[burst.length - 1].t > burstSeconds) close();
        burst.push(toggle);
    }
    close();
    return out;
}

// events    from usagelog.readEvents
// ruleFor   (screen, ids) -> 'show' | 'hide' | 'bypass' | 'none', the rule now
// decisions {dismissed: {id: t}, snoozed: {id: until}, handled: {pair: t}}
// wishes    [{app, action}] rules the person has asked for, offered until set
// screens   screen names a wish can apply to (ignored when isolated is false)
export function suggest(events, {now, ruleFor, isolated = true, decisions = {}, wishes = [], screens = [],
    options = OPTIONS}) {
    const {dismissed = {}, snoozed = {}, handled = {}} = decisions;
    const hidden = id => Object.hasOwn(dismissed, id) || (snoozed[id] ?? 0) > now;
    const out = [];
    const fromHabit = new Set();

    for (const group of summarize(events, {isolated, options}).values()) {
        const {screen, app, ids} = group;
        const current = ruleFor(screen, ids);
        if (current === 'bypass') continue;
        const since = handled[pairId(screen, app)] ?? 0;
        // Presses made while another rule was in force say nothing about this one.
        const counted = collapseBursts(group.toggles.filter(t => t.t > since && t.rule === current),
            options.burstSeconds);
        if (counted.length < options.minToggles) continue;
        const days = new Set(counted.map(t => dayOf(t.t))).size;
        if (days < options.minDays) continue;
        const toShow = counted.filter(t => t.shown).length;
        const toHide = counted.length - toShow;
        if (Math.max(toShow, toHide) / counted.length < options.share) continue;
        const action = toShow > toHide ? 'show' : 'hide';
        if (action === current) continue;
        fromHabit.add(pairId(screen, app));
        const id = suggestionId(screen, app, action);
        if (hidden(id)) continue;
        out.push({id, screen, app, action, current, reason: current === 'none' ? 'habit' : 'override',
            toHide, toShow, days});
    }
    out.sort((a, b) => (b.toHide + b.toShow) - (a.toHide + a.toShow) ||
        a.app.localeCompare(b.app) || a.screen.localeCompare(b.screen));

    for (const {app, action} of wishes) {
        for (const screen of isolated ? screens : [ALL_SCREENS]) {
            const pair = pairId(screen, app);
            // What the person does now outranks what they asked for earlier,
            // and a rule they have decided on once is not asked about again.
            if (fromHabit.has(pair) || Object.hasOwn(handled, pair)) continue;
            const current = ruleFor(screen, [app]);
            const id = suggestionId(screen, app, action);
            if (current === action || current === 'bypass' || hidden(id)) continue;
            out.push({id, screen, app, action, current, reason: 'wish', toHide: 0, toShow: 0, days: 0});
        }
    }
    return out;
}
