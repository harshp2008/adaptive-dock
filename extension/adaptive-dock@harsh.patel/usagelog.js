// The usage log behind the hide/show suggestions: which app had focus on which
// screen, whether that dock was shown, and when the app shortcut was pressed.
// It holds app ids, screen names and times, and nothing else: no window titles,
// no workspace names. One JSON line per event, one file per local day.
//
// No Shell or GTK imports, so tests/unit can run it with plain gjs.
// Every function takes the state folder (normally ~/.local/state) first.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

export const LIMITS = {
    keepDays: 14,               // today and the 13 days before it
    dayBytes: 512 * 1024,       // nothing is added to a day file beyond this
    focusBytes: 384 * 1024,     // focus events stop here, leaving room for toggles
    totalBytes: 4 * 1024 * 1024, // oldest days are removed above this
    bufferLines: 64,            // written at once when this many are waiting
    flushSeconds: 10,           // else after this long
    maxIds: 5,
    maxIdLength: 128,
};

const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const RULES = ['show', 'hide', 'bypass'];

export function usageDir(stateDir) {
    return GLib.build_filenamev([stateDir, 'adaptive-dock', 'usage']);
}

export function dayName(t) {
    return GLib.DateTime.new_from_unix_local(t).format('%Y-%m-%d');
}

// The first day that is still kept.
function firstDay(now, keepDays) {
    return GLib.DateTime.new_from_unix_local(now).add_days(1 - keepDays).format('%Y-%m-%d');
}

// An app id or a screen name: short, one line, and not a path. "window:12" is
// the Shell's stand-in for a window with no app, different every time.
export function isValidName(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= LIMITS.maxIdLength &&
        // eslint-disable-next-line no-control-regex
        !/[\u0000-\u001f\u007f\u2028\u2029/\\]/.test(value) && !value.startsWith('window:');
}

export function cleanIds(ids) {
    if (!Array.isArray(ids)) return [];
    return [...new Set(ids.filter(isValidName))].slice(0, LIMITS.maxIds);
}

// One line of a log file, or null when it is not a usable event. Only the
// known fields are returned.
export function parseLine(line) {
    let v;
    try {
        v = JSON.parse(line);
    } catch (_e) {
        return null;
    }
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
    if (!Number.isSafeInteger(v.t) || v.t <= 0) return null;
    if (v.e === 'end') return {t: v.t, e: 'end'};
    if (v.e !== 'focus' && v.e !== 'toggle') return null;
    const ids = cleanIds(v.ids);
    if (ids.length === 0 || !isValidName(v.screen) || typeof v.shown !== 'boolean') return null;
    const event = {t: v.t, e: v.e, ids, screen: v.screen, shown: v.shown};
    if (RULES.includes(v.rule)) event.rule = v.rule;
    return event;
}

// Size of a regular file, 0 when there is none, null for anything else (a
// folder or a symbolic link is left alone).
function regularSize(file) {
    try {
        const info = file.query_info('standard::type,standard::size', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        return info.get_file_type() === Gio.FileType.REGULAR ? info.get_size() : null;
    } catch (e) {
        return e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) ? 0 : null;
    }
}

// Day files in the folder, oldest first: [{day, path, size}].
function dayFiles(stateDir) {
    const dir = usageDir(stateDir);
    const files = [];
    try {
        const en = Gio.File.new_for_path(dir).enumerate_children('standard::name,standard::type,standard::size',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        let info;
        while ((info = en.next_file(null)) !== null) {
            const match = DAY_FILE.exec(info.get_name());
            if (match && info.get_file_type() === Gio.FileType.REGULAR)
                files.push({day: match[1], path: GLib.build_filenamev([dir, info.get_name()]), size: info.get_size()});
        }
        en.close(null);
    } catch (_e) {}
    return files.sort((a, b) => a.day.localeCompare(b.day));
}

function remove(path) {
    try {
        Gio.File.new_for_path(path).delete(null);
        return true;
    } catch (_e) {
        return false;
    }
}

// Remove days that are too old, then the oldest ones while the folder is too
// big. Only files named like a day file are ever touched.
export function prune(stateDir, now, limits = LIMITS) {
    const first = firstDay(now, limits.keepDays);
    const today = dayName(now);
    const kept = dayFiles(stateDir).filter(f => f.day >= first || !remove(f.path));
    let total = kept.reduce((sum, f) => sum + f.size, 0);
    for (const file of kept) {
        if (total <= limits.totalBytes || file.day === today) break;
        if (remove(file.path)) total -= file.size;
    }
}

// Events of the kept days in time order. Broken lines are skipped and counted,
// so one bad write loses one event and nothing else.
export function readEvents(stateDir, now, limits = LIMITS) {
    const first = firstDay(now, limits.keepDays);
    const events = [];
    let skipped = 0;
    for (const file of dayFiles(stateDir)) {
        // Far over the cap means something other than this log wrote it.
        if (file.day < first || file.size > 2 * limits.dayBytes) continue;
        let text;
        try {
            const [, bytes] = Gio.File.new_for_path(file.path).load_contents(null);
            text = new TextDecoder().decode(bytes);
        } catch (_e) {
            continue;
        }
        for (const line of text.split('\n')) {
            if (line === '') continue;
            const event = parseLine(line);
            // A little slack for clock corrections; anything later is not ours to count.
            if (event && event.t <= now + 300 && dayName(event.t) >= first) events.push(event);
            else if (!event) skipped++;
        }
    }
    events.sort((a, b) => a.t - b.t);
    return {events, skipped};
}

// Delete the whole history. Returns how many day files were removed.
export function clear(stateDir) {
    return dayFiles(stateDir).filter(f => remove(f.path)).length;
}

function endsWithNewline(file, size) {
    const stream = file.read(null);
    try {
        stream.seek(size - 1, GLib.SeekType.SET, null);
        const data = stream.read_bytes(1, null).get_data();
        return data?.[0] === 0x0a;
    } finally {
        stream.close(null);
    }
}

// Collects events in the Shell and writes them in small batches.
export class UsageLog {
    constructor(stateDir, {now = () => Math.floor(Date.now() / 1000), limits = LIMITS} = {}) {
        this._stateDir = stateDir;
        this._now = now;
        this._limits = limits;
        this._buffer = [];
        this._timer = 0;
        this._last = null;      // what the log currently says is focused
        this._prunedDay = null;
        this._warned = false;
    }

    // ids: the window's app ids, best first. Repeats of the same state are not
    // written. A window without a usable id ends the previous app's time.
    focus(ids, screen, shown, rule) {
        const event = this._event('focus', ids, screen, shown, rule);
        if (!event) {
            this.end();
            return;
        }
        const state = this._stateOf(event);
        if (state === this._last) return;
        this._last = state;
        this._add(event);
    }

    toggle(ids, screen, shown, rule) {
        const event = this._event('toggle', ids, screen, shown, rule);
        if (!event) return;
        this._last = this._stateOf(event);
        this._add(event);
    }

    // No app is focused any more (empty desktop, lock screen, disable).
    end() {
        if (this._last === null || this._last === 'end') return;
        this._last = 'end';
        this._add({t: this._now(), e: 'end'});
    }

    _event(e, ids, screen, shown, rule) {
        const clean = cleanIds(ids);
        if (clean.length === 0 || !isValidName(screen) || typeof shown !== 'boolean') return null;
        const event = {t: this._now(), e, ids: clean, screen, shown};
        if (RULES.includes(rule)) event.rule = rule;
        return event;
    }

    _stateOf(event) {
        return JSON.stringify([event.ids[0], event.screen, event.shown, event.rule ?? null]);
    }

    _add(event) {
        this._buffer.push(event);
        if (this._buffer.length >= this._limits.bufferLines) {
            this.flush();
        } else if (!this._timer) {
            this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, this._limits.flushSeconds, () => {
                this._timer = 0;
                this.flush();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _stopTimer() {
        if (this._timer) GLib.source_remove(this._timer);
        this._timer = 0;
    }

    flush() {
        this._stopTimer();
        const events = this._buffer;
        this._buffer = [];
        if (events.length === 0) return;
        try {
            const dir = usageDir(this._stateDir);
            GLib.mkdir_with_parents(dir, 0o700);
            const byDay = new Map();
            for (const event of events) {
                const day = dayName(event.t);
                if (!byDay.has(day)) byDay.set(day, []);
                byDay.get(day).push(event);
            }
            for (const [day, list] of byDay)
                this._append(GLib.build_filenamev([dir, `${day}.jsonl`]), list);
            const today = dayName(this._now());
            if (today !== this._prunedDay) {
                prune(this._stateDir, this._now(), this._limits);
                this._prunedDay = today;
            }
        } catch (e) {
            // A full disk or a bad permission loses these events, never the dock.
            if (!this._warned) console.warn(`Adaptive Dock: could not write the usage log: ${e.message}`);
            this._warned = true;
        }
    }

    _append(path, events) {
        const file = Gio.File.new_for_path(path);
        let size = regularSize(file);
        if (size === null) throw new Error(`${path} is not a regular file`);
        const encoder = new TextEncoder();
        // A crash can leave half a line; start on a new one.
        let text = size > 0 && !endsWithNewline(file, size) ? '\n' : '';
        size += text.length;
        for (const event of events) {
            const line = `${JSON.stringify(event)}\n`;
            const bytes = encoder.encode(line).length;
            const cap = event.e === 'toggle' ? this._limits.dayBytes : this._limits.focusBytes;
            if (size + bytes > cap) continue;
            text += line;
            size += bytes;
        }
        if (text === '' || text === '\n') return;
        const stream = file.append_to(Gio.FileCreateFlags.PRIVATE, null);
        try {
            stream.write_all(encoder.encode(text), null);
        } finally {
            stream.close(null);
        }
    }

    // Forget what is waiting to be written (the history was just cleared).
    discard() {
        this._stopTimer();
        this._buffer = [];
        this._last = null;
    }

    destroy() {
        this.end();
        this.flush();
    }
}
