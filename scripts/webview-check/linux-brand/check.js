// Run the bundled Channels fixture in the same WebKitGTK engine as the Linux app.
imports.gi.versions.Gtk = "3.0";
imports.gi.versions.WebKit2 = "4.1";
const { Gio, Gtk, WebKit2 } = imports.gi;
Gtk.init(null);
// Use real WebView widths for the split workspace and full-screen search.
// Use native page zoom, as the Linux desktop does. Older WebKitGTK
// applies CSS zoom twice to some percentage-height descendants.
for (const [width, zoom] of [
  [1100],
  [700],
  [1250, 1],
  [950, 1.25],
  [400, 1.25],
]) {
  const window = new Gtk.Window();
  window.set_default_size(width, 800);
  const view = new WebKit2.WebView();
  if (zoom) view.set_zoom_level(zoom);
  view.get_settings().set_allow_file_access_from_file_urls(true);
  let result;
  view.connect("notify::title", () => {
    const title = view.get_title();
    if (title === "PASS" || title?.startsWith("FAIL:")) {
      result = title;
      Gtk.main_quit();
    }
  });
  window.add(view);
  window.show_all();
  view.load_uri(
    Gio.File.new_for_commandline_arg(ARGV[0]).get_uri() +
      (zoom ? "#thread-" + Math.round(width / zoom) : ""),
  );
  Gtk.main();
  window.destroy();
  if (result !== "PASS") throw Error(result);
}
print("Linux Channels passed search and paired thread checks.");
