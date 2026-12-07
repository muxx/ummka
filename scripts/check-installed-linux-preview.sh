#!/bin/sh
# Run in a disposable D-Bus and X11 session after installing the package.
set -eu

fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export HOME="$fixture" XDG_DATA_HOME="$fixture/data" XDG_CACHE_HOME="$fixture/cache"
export XDG_CONFIG_HOME="$fixture/config" XDG_RUNTIME_DIR="$fixture/run"
mkdir -m 700 "$XDG_RUNTIME_DIR" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_CONFIG_HOME"
export LANG=C.UTF-8 LANGUAGE=en MESA_SHADER_CACHE_DISABLE=true
dbus-update-activation-environment DISPLAY XAUTHORITY HOME XDG_RUNTIME_DIR XDG_DATA_HOME XDG_CACHE_HOME XDG_CONFIG_HOME LANG LANGUAGE
gdbus call --session --dest org.a11y.Bus --object-path /org/a11y/bus \
    --method org.freedesktop.DBus.Properties.Set org.a11y.Status IsEnabled '<true>' >/dev/null

launcher=/usr/share/applications/Ummka.desktop
dpkg-query -S "$launcher" | grep -Fx "ummka: $launcher"
test -s /usr/share/icons/hicolor/128x128/apps/ummka.png
gio launch "$launcher"
window=$(timeout 30 xdotool search --sync --onlyvisible --name '^Ummka$' | head -n 1)
test -n "$window"
pid=$(xdotool getwindowpid "$window")
test "$(readlink "/proc/$pid/exe")" = /usr/bin/ummka
timeout 45 gjs scripts/check-linux-entry-form.js "$pid"
kill "$pid"
