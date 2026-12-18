// Test client: opens one plain window with the given app id and title.
// Usage: gjs win.js <app.id> <title>
imports.gi.versions.Gtk = '4.0';
const {Gtk} = imports.gi;
const [appId, title] = ARGV;
const app = new Gtk.Application({application_id: appId});
app.connect('activate', () => {
    const w = new Gtk.ApplicationWindow({application: app, title: title || appId, default_width: 500, default_height: 350});
    w.present();
});
app.run([]);
