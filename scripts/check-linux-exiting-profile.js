// Exit inside the action, before GApplication can acknowledge it on D-Bus.
const { Gio, GLib } = imports.gi;
const owner = new Gio.Application({ application_id: ARGV[0] });
const present = new Gio.SimpleAction({
  name: "present",
  parameter_type: new GLib.VariantType("s"),
});
present.connect("activate", () => imports.system.exit(0));
owner.add_action(present);
owner.register(null);
if (owner.get_is_remote()) throw new Error("Expected an unused profile");
print("ready");
new GLib.MainLoop(null, false).run();
