// Small test runner shared by the unit test files. Each file is run with
// `gjs -m <file> <empty folder>`; see run.sh.

import GLib from 'gi://GLib';
import System from 'system';

const ROOT = ARGV[0];
if (!ROOT) {
    printerr('usage: gjs -m <test file> <empty folder>');
    System.exit(2);
}

const tests = [];
export const test = (name, fn) => tests.push({name, fn});

let folder = 0;
// A fresh folder for each call. name keeps the files' folders apart.
export const freshDir = name => {
    const dir = GLib.build_filenamev([ROOT, `${name}${++folder}`]);
    GLib.mkdir_with_parents(dir, 0o755);
    return dir;
};

export function eq(actual, expected, what = '') {
    const a = JSON.stringify(actual);
    const b = JSON.stringify(expected);
    if (a !== b) throw new Error(`${what} expected ${b}, got ${a}`);
}

export function run() {
    let failed = 0;
    for (const {name, fn} of tests) {
        try {
            fn();
            print(`PASS ${name}`);
        } catch (e) {
            failed++;
            print(`FAIL ${name}: ${e.message}\n${e.stack}`);
        }
    }
    print(`${tests.length - failed}/${tests.length} passed, ${failed} failed, 0 skipped`);
    System.exit(failed ? 1 : 0);
}
