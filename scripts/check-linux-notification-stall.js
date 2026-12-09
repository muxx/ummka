// Private test bus. Keep CloseNotification unanswered while servicing Notify.
const { Gio, GLib } = imports.gi;
const name = "org.freedesktop.Notifications";
const xml = `<node><interface name="${name}">
  <method name="GetCapabilities"><arg type="as" direction="out"/></method>
  <method name="GetServerInformation">${'<arg type="s" direction="out"/>'.repeat(4)}</method>
  <method name="Notify">
    ${["s", "u", "s", "s", "s", "as", "a{sv}", "i"].map((type) => `<arg type="${type}" direction="in"/>`).join("")}
    <arg type="u" direction="out"/>
  </method>
  <method name="CloseNotification"><arg type="u" direction="in"/></method>
</interface></node>`;
const daemon = Gio.DBusExportedObject.wrapJSObject(xml, {
  GetCapabilities: () => ["actions"],
  GetServerInformation: () => ["Test service", "Ummka", "1", "1.2"],
  Notify: () => 10,
  CloseNotificationAsync() {},
});
Gio.bus_own_name(
  Gio.BusType.SESSION,
  name,
  Gio.BusNameOwnerFlags.NONE,
  (bus) => daemon.export(bus, "/org/freedesktop/Notifications"),
  null,
  null,
);
new GLib.MainLoop(null, false).run();
