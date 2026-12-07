// Run with GJS on the disposable desktop used for the installed package check.
imports.gi.versions.Atspi = "2.0";
const { Atspi, GLib } = imports.gi;

function hasContinueButton(node) {
  if (
    node.get_role() === Atspi.Role.PUSH_BUTTON &&
    node.get_name() === "Continue"
  ) {
    return true;
  }
  for (let index = 0; index < node.get_child_count(); index++) {
    const child = node.get_child_at_index(index);
    if (child && hasContinueButton(child)) return true;
  }
  return false;
}

Atspi.init();
const desktop = Atspi.get_desktop(0);
const deadline = GLib.get_monotonic_time() + 30_000_000;
while (!hasContinueButton(desktop)) {
  if (GLib.get_monotonic_time() >= deadline) {
    throw new Error("Missing Continue button on the server connection form");
  }
  GLib.usleep(200_000);
}
console.log("The packaged server connection form is ready.");
