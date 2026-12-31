// Unit tests for usagelog.js, with made-up apps and a made-up clock.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import * as Log from '../../extension/adaptive-dock@harsh.patel/usagelog.js';
import {test, freshDir, eq, run} from './harness.js';

// Noon local time, so a few hours either way stay on the same day.
const NOW = GLib.DateTime.new_local(2026, 6, 20, 12, 0, 0).to_unix();
const DAY = 86400;

const state = () => freshDir('log');
const dayPath = (dir, t) => GLib.build_filenamev([Log.usageDir(dir), `${Log.dayName(t)}.jsonl`]);
const readText = path => {
    try {
        const [, bytes] = GLib.file_get_contents(path);
        return new TextDecoder().decode(bytes);
    } catch (_e) {
        return null;
    }
};
const writeText = (path, text) => {
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700);
    GLib.file_set_contents(path, text);
};
const mode = path => Gio.File.new_for_path(path).query_info('unix::mode', 0, null).get_attribute_uint32('unix::mode') & 0o777;

// A log whose clock the test moves.
const newLog = (dir, limits = Log.LIMITS) => {
    const clock = {t: NOW};
    const log = new Log.UsageLog(dir, {now: () => clock.t, limits});
    return {log, clock};
};
const events = (dir, now = NOW) => Log.readEvents(dir, now).events;
const line = (t, extra = {}) => `${JSON.stringify({t, e: 'focus', ids: ['test.A'], screen: 'eDP-1', shown: true, ...extra})}\n`;

test('write: focus, toggle and end come back in order', () => {
    const dir = state();
    const {log, clock} = newLog(dir);
    log.focus(['test.A', 'testa'], 'eDP-1', true, 'none');
    clock.t += 10;
    log.toggle(['test.A', 'testa'], 'eDP-1', false, 'show');
    clock.t += 10;
    log.end();
    log.flush();
    eq(events(dir), [
        {t: NOW, e: 'focus', ids: ['test.A', 'testa'], screen: 'eDP-1', shown: true},
        {t: NOW + 10, e: 'toggle', ids: ['test.A', 'testa'], screen: 'eDP-1', shown: false, rule: 'show'},
        {t: NOW + 20, e: 'end'},
    ]);
    log.destroy();
});
test('privacy: only the known fields are on disk', () => {
    const dir = state();
    const {log} = newLog(dir);
    log.focus(['test.A'], 'eDP-1', true, 'hide');
    log.toggle(['test.A'], 'eDP-1', false, 'something else');
    log.destroy();
    const keys = readText(dayPath(dir, NOW)).trim().split('\n').map(l => Object.keys(JSON.parse(l)).join(','));
    eq(keys, ['t,e,ids,screen,shown,rule', 't,e,ids,screen,shown', 't,e']);
});
test('privacy: the folder and the files are for this user only', () => {
    const dir = state();
    const {log} = newLog(dir);
    log.focus(['test.A'], 'eDP-1', true);
    log.destroy();
    eq([mode(Log.usageDir(dir)), mode(dayPath(dir, NOW))], [0o700, 0o600]);
});
test('ids: paths, window:N, control characters and long text are left out', () => {
    eq(Log.cleanIds(['window:12', '/usr/bin/x', 'C:\\x.exe', 'a\nb', 'x'.repeat(129), '', 7, 'test.A', 'test.A',
        'Google Chrome']), ['test.A', 'Google Chrome']);
    eq(Log.cleanIds(['a', 'b', 'c', 'd', 'e', 'f']).length, 5);
    eq(Log.cleanIds(null), []);
});
test('ids: a window with no usable id ends the previous app instead', () => {
    const dir = state();
    const {log, clock} = newLog(dir);
    log.focus(['test.A'], 'eDP-1', true);
    clock.t += 5;
    log.focus(['window:3'], 'eDP-1', true);
    log.destroy();
    eq(events(dir).map(e => e.e), ['focus', 'end']);
});
test('dedupe: the same app, screen and state is written once', () => {
    const dir = state();
    const {log, clock} = newLog(dir);
    for (let i = 0; i < 4; i++) {
        clock.t += 1;
        log.focus(['test.A'], 'eDP-1', true);
    }
    log.focus(['test.A'], 'eDP-1', false);
    log.focus(['test.A'], 'USC-UScreen', false);
    log.end();
    log.end();
    log.destroy();
    eq(events(dir, NOW + 60).map(e => e.e), ['focus', 'focus', 'focus', 'end']);
});
test('dedupe: the focus report after a toggle adds nothing', () => {
    const dir = state();
    const {log} = newLog(dir);
    log.focus(['test.A'], 'eDP-1', true);
    log.toggle(['test.A'], 'eDP-1', false);
    log.focus(['test.A'], 'eDP-1', false);
    log.flush();
    eq(events(dir).map(e => e.e), ['focus', 'toggle']);
    log.destroy();
});
test('end: nothing is written when nothing was focused', () => {
    const dir = state();
    const {log} = newLog(dir);
    log.end();
    log.destroy();
    eq(readText(dayPath(dir, NOW)), null);
});
test('buffer: written when full, without waiting for the timer', () => {
    const dir = state();
    const {log} = newLog(dir, {...Log.LIMITS, bufferLines: 2});
    log.focus(['test.A'], 'eDP-1', true);
    eq(readText(dayPath(dir, NOW)), null);
    log.focus(['test.B'], 'eDP-1', true);
    eq(events(dir).length, 2);
    log.destroy();
});
test('discard: waiting events are dropped', () => {
    const dir = state();
    const {log} = newLog(dir);
    log.focus(['test.A'], 'eDP-1', true);
    log.discard();
    log.destroy();
    eq(readText(dayPath(dir, NOW)), null);
});
test('days: events go into the file of their own local day', () => {
    const dir = state();
    const {log, clock} = newLog(dir);
    log.focus(['test.A'], 'eDP-1', true);
    clock.t += DAY;
    log.focus(['test.B'], 'eDP-1', true);
    log.flush();
    eq([readText(dayPath(dir, NOW)).includes('test.A'), readText(dayPath(dir, NOW + DAY)).includes('test.B')], [true, true]);
    eq(events(dir, NOW + DAY).map(e => e.ids[0]), ['test.A', 'test.B']);
    log.destroy();
});
test('cap: focus events stop first, toggles keep the rest of the day', () => {
    const dir = state();
    const {log, clock} = newLog(dir, {...Log.LIMITS, focusBytes: 200, dayBytes: 400, bufferLines: 1});
    for (let i = 0; i < 20; i++) {
        clock.t += 1;
        log.focus([`test.App${i}`], 'eDP-1', true);
    }
    const afterFocus = readText(dayPath(dir, NOW)).length;
    for (let i = 0; i < 20; i++) {
        clock.t += 1;
        log.toggle(['test.A'], 'eDP-1', i % 2 === 0);
    }
    const size = readText(dayPath(dir, NOW)).length;
    eq([afterFocus <= 200, size > 200, size <= 400], [true, true, true]);
    log.destroy();
});
test('corrupt: broken lines are skipped and the rest is read', () => {
    const dir = state();
    writeText(dayPath(dir, NOW), [
        line(NOW).trim(),
        '{"t":',
        'null', '[1,2]', '"text"',
        line(NOW, {t: 'soon'}).trim(),
        line(NOW, {e: 'other'}).trim(),
        line(NOW, {ids: []}).trim(),
        line(NOW, {ids: 'test.A'}).trim(),
        line(NOW, {screen: 3}).trim(),
        line(NOW, {shown: 'yes'}).trim(),
        line(NOW + 1, {title: 'a window title'}).trim(),
    ].join('\n'));
    const res = Log.readEvents(dir, NOW + 60);
    eq([res.events.length, res.skipped], [2, 10]);
    eq(Object.keys(res.events[1]), ['t', 'e', 'ids', 'screen', 'shown']);
});
test('corrupt: binary rubbish loses only itself', () => {
    const dir = state();
    const bytes = new Uint8Array([0, 255, 254, 10, ...new TextEncoder().encode(line(NOW))]);
    GLib.mkdir_with_parents(Log.usageDir(dir), 0o700);
    Gio.File.new_for_path(dayPath(dir, NOW)).replace_contents(bytes, null, false, 0, null);
    eq(events(dir).length, 1);
});
test('corrupt: after half a line, the next event starts on a new one', () => {
    const dir = state();
    writeText(dayPath(dir, NOW), `${line(NOW)}{"t":17`);
    const {log, clock} = newLog(dir);
    clock.t += 5;
    log.focus(['test.B'], 'eDP-1', true);
    log.destroy();
    eq(events(dir, NOW + 60).filter(e => e.e === 'focus').map(e => e.ids[0]), ['test.A', 'test.B']);
});
test('corrupt: a symbolic link is neither followed nor written to', () => {
    const dir = state();
    const target = GLib.build_filenamev([dir, 'somebody-elses-file']);
    writeText(target, 'keep me\n');
    GLib.mkdir_with_parents(Log.usageDir(dir), 0o700);
    Gio.File.new_for_path(dayPath(dir, NOW)).make_symbolic_link(target, null);
    const {log} = newLog(dir);
    log.focus(['test.A'], 'eDP-1', true);
    log.destroy();
    eq(readText(target), 'keep me\n');
    eq(events(dir), []);
    Log.prune(dir, NOW + 40 * DAY);
    eq(readText(target), 'keep me\n');
});
test('corrupt: an unwritable place loses events and does not throw', () => {
    const dir = state();
    writeText(GLib.build_filenamev([dir, 'adaptive-dock']), 'a file where the folder should be');
    const {log} = newLog(dir);
    log.focus(['test.A'], 'eDP-1', true);
    log.destroy();
    eq(events(dir), []);
});
test('corrupt: a file far over the cap is not read', () => {
    const dir = state();
    writeText(dayPath(dir, NOW), line(NOW).repeat(10));
    eq(Log.readEvents(dir, NOW, {...Log.LIMITS, dayBytes: 100}).events, []);
});
test('keep: fourteen days, today included', () => {
    const dir = state();
    for (const age of [0, 13, 14, 30]) writeText(dayPath(dir, NOW - age * DAY), line(NOW - age * DAY));
    writeText(GLib.build_filenamev([Log.usageDir(dir), 'notes.txt']), 'not a day file');
    eq(events(dir).map(e => (NOW - e.t) / DAY), [13, 0]);
    Log.prune(dir, NOW);
    eq([0, 13, 14, 30].map(age => readText(dayPath(dir, NOW - age * DAY)) !== null), [true, true, false, false]);
    eq(readText(GLib.build_filenamev([Log.usageDir(dir), 'notes.txt'])), 'not a day file');
});
test('keep: events dated in the future are not counted', () => {
    const dir = state();
    writeText(dayPath(dir, NOW), line(NOW) + line(NOW + 3600));
    eq(events(dir).length, 1);
});
test('keep: the first write of a day removes old days', () => {
    const dir = state();
    writeText(dayPath(dir, NOW - 20 * DAY), line(NOW - 20 * DAY));
    const {log} = newLog(dir);
    log.focus(['test.A'], 'eDP-1', true);
    log.destroy();
    eq(readText(dayPath(dir, NOW - 20 * DAY)), null);
});
test('keep: over the total size the oldest days go, never today', () => {
    const dir = state();
    for (const age of [0, 1, 2, 3]) writeText(dayPath(dir, NOW - age * DAY), line(NOW - age * DAY));
    const one = line(NOW).length;
    const left = () => [0, 1, 2, 3].map(age => readText(dayPath(dir, NOW - age * DAY)) !== null);
    Log.prune(dir, NOW, {...Log.LIMITS, totalBytes: 2 * one});
    eq(left(), [true, true, false, false]);
    Log.prune(dir, NOW, {...Log.LIMITS, totalBytes: 1});
    eq(left(), [true, false, false, false]);
});
test('clear: removes every day file and nothing else', () => {
    const dir = state();
    for (const age of [0, 1]) writeText(dayPath(dir, NOW - age * DAY), line(NOW - age * DAY));
    writeText(GLib.build_filenamev([Log.usageDir(dir), 'notes.txt']), 'x');
    eq(Log.clear(dir), 2);
    eq([events(dir), readText(GLib.build_filenamev([Log.usageDir(dir), 'notes.txt']))], [[], 'x']);
});
test('read: with no folder there is nothing', () => {
    eq(Log.readEvents(state(), NOW), {events: [], skipped: 0});
});

run();
