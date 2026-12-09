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
  <method name="ReleaseDelivery"/>
  <method name="Withdrawn"><arg type="au" direction="out"/></method>
  <method name="CloseNotification"><arg type="u" direction="in"/></method>
</interface></node>`;
const releaseOnDelivery = ARGV[0] === "release";
const clickOnClose = ARGV[0] === "click";
const stallProbe = ARGV[0] === "probe";
const stallDelivery = ARGV[0] === "delivery";
const stallReplacement = ARGV[0] === "replace";
const active = new Set();
const withdrawn = [];
let nextId = 10;
let heldDelivery;

function click(invocation, id, token) {
  const conn = invocation.get_connection();
  for (const [signal, value] of [
    ["ActivationToken", token],
    ["ActionInvoked", "default"],
  ]) {
    conn.emit_signal(
      invocation.get_sender(),
      "/org/freedesktop/Notifications",
      name,
      signal,
      new GLib.Variant("(us)", [id, value]),
    );
  }
}

let card = 0;
let waiting = false;
const daemon = Gio.DBusExportedObject.wrapJSObject(xml, {
  GetCapabilitiesAsync(_args, invocation) {
    if (stallProbe && card) {
      waiting = true;
      return;
    }
    invocation.return_value(new GLib.Variant("(as)", [["actions"]]));
  },
  GetServerInformation: () => [
    waiting ? "Request pending" : "Test service",
    "Ummka",
    "1",
    "1.2",
  ],
  NotifyAsync(args, invocation) {
    if (stallDelivery || stallReplacement) {
      const previous = args[1];
      if (previous && !active.has(previous))
        throw new Error("Unknown replaces_id");
      const id = previous || nextId++;
      if ((stallDelivery && id === 11) || (stallReplacement && previous)) {
        heldDelivery = { invocation, id };
        // Send the unresolved action first. The unrelated action is a barrier
        // proving the client has already seen it before ReleaseDelivery.
        click(invocation, id, "awaiting-reply");
        click(invocation, 10, "already-delivered");
        click(invocation, 10, "duplicate");
        return;
      }
      active.add(id);
      invocation.return_value(new GLib.Variant("(u)", [id]));
      return;
    }
    if (releaseOnDelivery) {
      daemon
        .get_connection()
        .call_sync(
          "org.freedesktop.DBus",
          "/org/freedesktop/DBus",
          "org.freedesktop.DBus",
          "ReleaseName",
          new GLib.Variant("(s)", [name]),
          null,
          0,
          1000,
          null,
        );
    }
    card = 10;
    invocation.return_value(new GLib.Variant("(u)", [args[1] || card]));
  },
  ReleaseDelivery() {
    if (!heldDelivery) throw new Error("No held delivery");
    const { invocation, id } = heldDelivery;
    active.add(id);
    invocation.return_value(new GLib.Variant("(u)", [id]));
    heldDelivery = null;
  },
  Withdrawn: () => withdrawn,
  CloseNotificationAsync([id], invocation) {
    if (stallDelivery || stallReplacement) {
      if (!active.delete(id)) throw new Error("Unknown card");
      withdrawn.push(id);
      invocation.return_value(null);
      return;
    }
    if (clickOnClose) {
      click(invocation, id, "click-before-close");
    } else if (!stallProbe && !releaseOnDelivery) {
      waiting = true;
      return;
    }
    if (id !== card) throw new Error("Unexpected card");
    card = 0;
    invocation.return_value(null);
  },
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
