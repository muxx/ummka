// Run with GJS on the disposable desktop used for the installed package check.
imports.gi.versions.Atspi = "2.0";
const { Atspi, GLib } = imports.gi;

function find(node, matches) {
  if (matches(node)) return node;
  for (let index = 0; index < node.get_child_count(); index++) {
    const child = node.get_child_at_index(index);
    const match = child && find(child, matches);
    if (match) return match;
  }
  return null;
}

function hasServerForm(frame) {
  return find(
    frame,
    (node) =>
      node.get_role() === Atspi.Role.FORM &&
      find(
        node,
        (input) =>
          input.get_name() === "Server address" &&
          input.get_state_set().contains(Atspi.StateType.EDITABLE),
      ) &&
      find(
        node,
        (button) =>
          button.get_role() === Atspi.Role.PUSH_BUTTON &&
          button.get_name() === "Continue",
      ),
  );
}

Atspi.init();
const pid = Number(ARGV[0]);
const desktop = Atspi.get_desktop(0);
const deadline = GLib.get_monotonic_time() + 30_000_000;
const context = GLib.MainContext.default();
// A WebKit subtree can change during any synchronous AT-SPI call. libatspi
// reports both removed applications and D-Bus failures for removed objects
// in the same error domain. Start each observation at the desktop again.
const atspiError = GLib.quark_from_string("atspi_error");
let lastReadError;

function hasPackagedForm() {
  for (let index = 0; index < desktop.get_child_count(); index++) {
    const app = desktop.get_child_at_index(index);
    if (!app || app.get_process_id() !== pid) continue;
    const match = find(
      app,
      (frame) =>
        frame.get_role() === Atspi.Role.FRAME &&
        frame.get_process_id() === pid &&
        frame.get_name() === "Ummka" &&
        hasServerForm(frame),
    );
    if (match) return true;
  }
  return false;
}

while (true) {
  while (context.pending() && GLib.get_monotonic_time() < deadline) {
    context.iteration(false);
  }
  try {
    if (hasPackagedForm()) break;
  } catch (error) {
    if (!(error instanceof GLib.Error && error.domain === atspiError))
      throw error;
    lastReadError = error;
  }
  if (GLib.get_monotonic_time() >= deadline) {
    throw new Error("Missing server connection form in the packaged window", {
      cause: lastReadError,
    });
  }
  GLib.usleep(200_000);
}
console.log("The packaged server connection form is ready.");
