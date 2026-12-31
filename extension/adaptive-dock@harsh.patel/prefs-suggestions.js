// The Suggestions page: the switch for the usage log, the suggested rules with
// Accept, Not now and Dismiss (with undo and redo), what was recorded, and the
// button that deletes it.

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Log from './usagelog.js';
import * as Engine from './suggest.js';
import * as Actions from './suggeststore.js';

const CFG = GLib.get_user_config_dir();
const STATE = GLib.get_user_state_dir();
const HISTORY_ROWS = 20;
const now = () => Math.floor(Date.now() / 1000);
const esc = text => GLib.markup_escape_text(text, -1);
const times = n => `${n} time${n === 1 ? '' : 's'}`;
const days = n => `${n} day${n === 1 ? '' : 's'}`;

function duration(seconds) {
    if (seconds < 60) return 'under a minute';
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes} min`;
    return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function buildSuggestionsPage(window, settings, screens) {
    const page = new Adw.PreferencesPage({title: 'Suggestions', icon_name: 'starred-symbolic'});
    const isPrimary = key => screens.list.find(s => s.key === key)?.isPrimary ?? false;
    const actions = new Actions.Decisions(STATE, CFG, {now, isPrimary});
    const appNames = new Map(Gio.AppInfo.get_all()
        .map(a => [(a.get_id() ?? '').replace(/\.desktop$/, ''), a.get_display_name()]));
    const appName = id => appNames.get(id) ?? id;
    // "" when there is nothing to tell apart.
    const screenName = key => {
        if (key === Engine.ALL_SCREENS) return '';
        const screen = screens.list.find(s => s.key === key);
        if (!screen) return `${key} (not connected)`;
        if (screens.list.length < 2) return '';
        // Two monitors of one make share a name; the connector tells them apart.
        const twin = screens.list.some(s => s.key !== key && s.name === screen.name);
        return twin ? `${screen.name} (${screen.connector})` : screen.name;
    };
    const on = key => (screenName(key) ? ` on ${screenName(key)}` : '');

    const button = (props, onClick) => {
        const b = new Gtk.Button({valign: Gtk.Align.CENTER, ...props});
        b.connect('clicked', onClick);
        return b;
    };
    let toast = null;
    const tell = (text, undoable = false) => {
        // One at a time, so its Undo always means the step it names.
        toast?.dismiss();
        toast = new Adw.Toast({title: esc(text)});
        if (undoable) {
            toast.button_label = 'Undo';
            toast.connect('button-clicked', () => undo());
        }
        window.add_toast(toast);
    };
    const bump = key => settings.set_int(key, settings.get_int(key) + 1);

    // Run one step, then tell the Shell and redraw. Rules may have changed.
    const run = fn => {
        try {
            fn();
        } catch (e) {
            console.warn(`Adaptive Dock: ${e.message}\n${e.stack}`);
            tell(`That did not work: ${e.message}`);
        }
        bump('rules-revision');
        sync();
    };
    const accept = s => run(() => {
        actions.accept(s);
        tell(`The dock will ${s.action} for ${appName(s.app)}${on(s.screen)}`, true);
    });
    const snooze = s => run(() => {
        actions.snooze(s);
        tell(`Will ask about ${appName(s.app)} again in ${days(Actions.SNOOZE_DAYS)}`, true);
    });
    const dismiss = s => run(() => {
        actions.dismiss(s);
        tell(`Will not suggest that for ${appName(s.app)} again`, true);
    });
    const restore = () => run(() => {
        if (actions.restoreDismissed()) tell('Dismissed suggestions can be offered again', true);
    });
    const undo = () => run(() => {
        const step = actions.undo();
        if (!step) return;
        const app = step.app ? appName(step.app) : '';
        if (step.kind === 'accept') {
            tell(step.keptRule ? `Kept the rule for ${app}: it was changed since`
                : `Took back the rule for ${app}${on(step.screen)}`);
        } else if (step.kind === 'snooze' && step.expired) {
            tell(`Those ${days(Actions.SNOOZE_DAYS)} are already over, so there is nothing to undo`);
        } else if (step.kind === 'restore') {
            tell('Dismissed again');
        } else {
            tell(`${app} can be suggested again`);
        }
    });
    const redo = () => run(() => {
        const step = actions.redo();
        if (!step) return;
        const app = step.app ? appName(step.app) : '';
        if (step.kind === 'accept') {
            if (step.keptRule) tell(`Kept the rule for ${app}: it was changed since`);
            else tell(`The dock will ${step.action} for ${app}${on(step.screen)}`, true);
        } else if (step.kind === 'snooze') {
            tell(step.expired ? `Those ${days(Actions.SNOOZE_DAYS)} are already over, so this cannot be redone`
                : `Will ask about ${app} again later`, !step.expired);
        } else if (step.kind === 'dismiss') {
            tell(`Will not suggest that for ${app} again`, true);
        } else {
            tell('Dismissed suggestions can be offered again', true);
        }
    });

    // ---- recording switch ----
    const recordGroup = new Adw.PreferencesGroup();
    const recordRow = new Adw.SwitchRow({
        title: 'Record app usage',
        subtitle: `Kept on this computer for ${days(Log.LIMITS.keepDays)}: app names, screen, dock shown or hidden, ` +
            'and times. No window titles.',
    });
    settings.bind('usage-logging', recordRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    recordGroup.add(recordRow);
    page.add(recordGroup);

    // ---- suggestions ----
    const {minToggles, minDays, share} = Engine.OPTIONS;
    const suggestGroup = new Adw.PreferencesGroup({
        title: 'Suggested rules',
        description: `From the app shortcut: ${times(minToggles)} or more, on ${days(minDays)} or more, ` +
            `${Math.round(share * 100)}% of them the same way. Nothing changes until you accept.`,
    });
    const undoButton = button({icon_name: 'edit-undo-symbolic', tooltip_text: 'Undo'}, undo);
    const redoButton = button({icon_name: 'edit-redo-symbolic', tooltip_text: 'Redo'}, redo);
    const header = new Gtk.Box({spacing: 6, valign: Gtk.Align.CENTER});
    header.append(undoButton);
    header.append(redoButton);
    suggestGroup.set_header_suffix(header);
    page.add(suggestGroup);

    const describe = s => {
        const parts = [`${s.action === 'hide' ? 'Hide' : 'Show'} the dock${on(s.screen)}`];
        const rule = s.current === 'none' ? '' : `the rule says ${s.current}, `;
        if (s.reason === 'wish') {
            parts.push(`${rule}you asked for this`);
        } else {
            const [main, other] = s.action === 'hide' ? [`hid it ${times(s.toHide)}`, s.toShow && `showed it ${times(s.toShow)}`]
                : [`showed it ${times(s.toShow)}`, s.toHide && `hid it ${times(s.toHide)}`];
            parts.push(`${rule}${rule ? 'but ' : ''}you ${main}${other ? ` and ${other}` : ''} on ${days(s.days)}`);
        }
        return parts.join(' · ');
    };

    // ---- what was recorded ----
    const historyGroup = new Adw.PreferencesGroup({
        title: `Last ${days(Log.LIMITS.keepDays)}`,
        description: `Up to ${HISTORY_ROWS} apps, most used first.`,
    });
    page.add(historyGroup);

    const dataGroup = new Adw.PreferencesGroup();
    const dismissedRow = new Adw.ActionRow({title: 'Dismissed suggestions'});
    dismissedRow.add_suffix(button({label: 'Allow again'}, restore));
    dataGroup.add(dismissedRow);
    const clearRow = new Adw.ActionRow({
        title: 'Clear history',
        subtitle: 'Delete what was recorded. Your rules and decisions stay. This cannot be undone.',
    });
    const clearButton = button({label: 'Clear…', css_classes: ['destructive-action']}, () => {
        const dialog = new Adw.MessageDialog({
            transient_for: window,
            modal: true,
            heading: 'Delete the recorded usage?',
            body: 'This cannot be undone.',
        });
        dialog.add_response('cancel', 'Cancel');
        dialog.add_response('delete', 'Delete');
        dialog.set_response_appearance('delete', Adw.ResponseAppearance.DESTRUCTIVE);
        dialog.connect('response', (_d, response) => {
            if (response !== 'delete') return;
            Log.clear(STATE);
            // The Shell may still hold events it has not written.
            bump('usage-cleared');
            sync();
        });
        dialog.present();
    });
    clearRow.add_suffix(clearButton);
    dataGroup.add(clearRow);
    page.add(dataGroup);

    let suggestRows = [];
    let historyRows = [];
    let built = '';
    const fill = (group, old, fresh) => {
        for (const row of old) group.remove(row);
        for (const row of fresh) group.add(row);
        return fresh;
    };

    const sync = () => {
        const isolated = settings.get_boolean('per-monitor-isolation');
        const logging = settings.get_boolean('usage-logging');
        const {events} = Log.readEvents(STATE, now());
        const decisions = actions.load();
        const suggestions = Engine.suggest(events, {
            now: now(),
            isolated,
            decisions,
            ruleFor: Actions.ruleReader(CFG, isPrimary),
            wishes: Actions.loadWishes(CFG),
            screens: screens.list.map(s => s.key),
        });
        const history = [...Engine.summarize(events, {isolated}).values()]
            .sort((a, b) => b.seconds - a.seconds || a.app.localeCompare(b.app))
            .slice(0, HISTORY_ROWS)
            .map(g => {
                const parts = [duration(g.seconds)];
                if (screenName(g.screen)) parts.unshift(screenName(g.screen));
                if (g.seconds > 0) parts.push(`dock hidden ${Math.round(100 * g.hiddenSeconds / g.seconds)}% of it`);
                const pressed = [g.toHide && `hid it ${times(g.toHide)}`, g.toShow && `showed it ${times(g.toShow)}`]
                    .filter(Boolean);
                if (pressed.length > 0) parts.push(`you ${pressed.join(', ')}`);
                return [appName(g.app), parts.join(' · ')];
            });
        const dismissed = Object.keys(decisions.dismissed).length;

        undoButton.sensitive = actions.canUndo;
        redoButton.sensitive = actions.canRedo;
        dismissedRow.visible = dismissed > 0;
        dismissedRow.subtitle = `${dismissed} will not be offered again`;
        clearRow.sensitive = events.length > 0;

        // Rows are only rebuilt when something in them changed.
        const signature = JSON.stringify([suggestions, suggestions.map(describe), history, logging]);
        if (signature === built) return;
        built = signature;

        const rows = suggestions.map(s => {
            const row = new Adw.ActionRow({title: esc(appName(s.app)), subtitle: esc(describe(s))});
            row.add_suffix(button({label: 'Accept', css_classes: ['suggested-action'],
                tooltip_text: `Accept for ${appName(s.app)}`}, () => accept(s)));
            row.add_suffix(button({label: 'Not now', tooltip_text: `Ask again in ${days(Actions.SNOOZE_DAYS)}`},
                () => snooze(s)));
            row.add_suffix(button({icon_name: 'window-close-symbolic', has_frame: false,
                tooltip_text: `Dismiss: never suggest this for ${appName(s.app)}`}, () => dismiss(s)));
            return row;
        });
        if (rows.length === 0) {
            rows.push(new Adw.ActionRow({
                title: 'No suggestions',
                subtitle: logging ? 'They appear once your use of the app shortcut shows a habit.'
                    : 'Turn on Record app usage to get suggestions.',
            }));
        }
        suggestRows = fill(suggestGroup, suggestRows, rows);

        const past = history.map(([title, subtitle]) => new Adw.ActionRow({title: esc(title), subtitle: esc(subtitle)}));
        historyRows = fill(historyGroup, historyRows, past);
        historyGroup.visible = past.length > 0;
    };

    // Changes are applied from idle, after the emitting widget is done.
    let queued = 0;
    const queue = () => {
        if (queued) return;
        queued = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            queued = 0;
            sync();
            return GLib.SOURCE_REMOVE;
        });
    };
    const ids = ['usage-logging', 'per-monitor-isolation', 'rules-revision']
        .map(key => settings.connect(`changed::${key}`, queue));
    // The log grows while the person is elsewhere; read it again on return.
    const activeId = window.connect('notify::is-active', () => window.is_active && queue());
    screens.onChange(queue);
    sync();

    return {
        page,
        destroy: () => {
            ids.forEach(id => settings.disconnect(id));
            window.disconnect(activeId);
            if (queued) GLib.source_remove(queued);
            queued = 0;
        },
    };
}
