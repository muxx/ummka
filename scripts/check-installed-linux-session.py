"""Exercise the installed binary in a disposable desktop session and Mattermost team."""
import os
import subprocess
import time
from pathlib import Path

import pyatspi as atspi
from gi.repository import GLib


def descendants(node):
    yield node
    for child in node:
        if child:
            yield from descendants(child)


def wait_for(app, role, name):
    deadline = time.monotonic() + 40
    visible = []
    while time.monotonic() < deadline:
        if app.poll() is not None:
            raise RuntimeError(f"Ummka exited with {app.returncode} before {name}")
        try:
            for process in atspi.Registry.getDesktop(0):
                if process and process.get_process_id() == app.pid:
                    visible = []
                    for node in descendants(process):
                        if not node.getState().contains(atspi.STATE_SHOWING):
                            continue
                        current_role = node.getRoleName()
                        if current_role in ("heading", "push button") and node.name:
                            visible.append(node.name)
                        if current_role == role and node.name == name:
                            return node
        except (GLib.Error, LookupError):
            # WebKit replaces the accessible tree when the visible screen changes.
            pass
        time.sleep(0.1)
    raise RuntimeError(f"Installed Ummka did not display {role} {name!r}. Visible screen: {visible}")


def enter(field, value):
    assert field.queryComponent().grabFocus()
    subprocess.run(["xdotool", "type", "--clearmodifiers", "--file", "-"],
                   input=value.encode(), check=True)
    subprocess.run(["xdotool", "key", "Return"], check=True)


def open_channel(sign_in):
    app = subprocess.Popen(["/usr/bin/ummka"])
    try:
        if sign_in:
            enter(wait_for(app, "entry", "Server address"), "https://mattermost:8065")
            method = wait_for(app, "push button", "Email or username")
            assert method.queryAction().doAction(0)
            enter(wait_for(app, "text", "Email or username"), "preview")
            enter(wait_for(app, "password text", "Password"), os.environ["PREVIEW_PASSWORD"])
        wait_for(app, "landmark", "Town Square")
    finally:
        if app.poll() is None:
            app.terminate()
            app.wait(timeout=10)


subprocess.run(["dbus-update-activation-environment", "DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR"], check=True)
control = Path(os.environ["XDG_RUNTIME_DIR"]) / "keyring"
control.mkdir(mode=0o700)
subprocess.run(["gnome-keyring-daemon", "--unlock", f"--control-directory={control}"],
               input=b"preview-keyring", check=True)
subprocess.run(["gnome-keyring-daemon", "--start", "--components=secrets", f"--control-directory={control}"], check=True)
open_channel(sign_in=True)
open_channel(sign_in=False)
print("The installed package signed in and restored Town Square after restart.")
