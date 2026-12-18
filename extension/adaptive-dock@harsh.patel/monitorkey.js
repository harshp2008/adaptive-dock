// Storage key for a screen, shared by the extension and the settings window so
// both read and write rules under the same name (exp 07, B7).
//
// Built-in panels (eDP, LVDS, DSI) keep their connector name, which is stable and
// is what existing rules use. Other screens use vendor-product (UScreen reports
// USC / UScreen) because EVDI connector names change between sessions (DVI-I-2 on
// 5 Nov, DVI-I-1 on 18 Dec). When two identical screens are connected, the one
// with the lowest serial keeps the plain key and the others get their serial
// added, so unplugging the second one does not rename the first.
//
// spec is [connector, vendor, product, serial]; logicalMonitors is the
// DisplayConfig GetCurrentState logical monitor list (spec list at index 5).
export function stableMonitorKey(spec, logicalMonitors) {
    const [connector, vendor, product, serial] = spec;
    if (/^(eDP|LVDS|DSI)-/.test(connector)) return connector;
    const clean = s => String(s ?? '').replace(/[^A-Za-z0-9_.-]/g, '_');
    if (!vendor || !product || String(vendor).toLowerCase() === 'unknown') return connector;
    let key = `${clean(vendor)}-${clean(product)}`;
    const serials = [];
    for (const lm of logicalMonitors ?? []) {
        const s = lm?.[5]?.[0];
        if (s && s[1] === vendor && s[2] === product) serials.push(String(s[3] ?? ''));
    }
    serials.sort();
    if (serials.length > 1 && String(serial ?? '') !== serials[0]) key += `-${clean(serial)}`;
    return key;
}
