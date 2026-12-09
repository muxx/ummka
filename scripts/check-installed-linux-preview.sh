#!/bin/sh
# Run in a disposable D-Bus and X11 session after installing the package.
set -eu

fixture=$(mktemp -d)
cleanup() {
    for pid in ${standalone_pid:-} ${closing_pid:-} ${contender_pid:-} ${peer_pid:-} ${main_pid:-} ${wm_pid:-}; do
        kill "$pid" 2>/dev/null || true
    done
    rm -rf "$fixture"
}
trap cleanup EXIT
export HOME="$fixture" XDG_DATA_HOME="$fixture/data" XDG_CACHE_HOME="$fixture/cache"
export XDG_CONFIG_HOME="$fixture/config" XDG_RUNTIME_DIR="$fixture/run"
mkdir -m 700 "$XDG_RUNTIME_DIR" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_CONFIG_HOME"
export LANG=C.UTF-8 LANGUAGE=en MESA_SHADER_CACHE_DISABLE=true
dbus-update-activation-environment DISPLAY XAUTHORITY HOME XDG_RUNTIME_DIR XDG_DATA_HOME XDG_CACHE_HOME XDG_CONFIG_HOME LANG LANGUAGE
gdbus call --session --dest org.a11y.Bus --object-path /org/a11y/bus \
    --method org.freedesktop.DBus.Properties.Set org.a11y.Status IsEnabled '<true>' >/dev/null

for source in public/sounds/notifications/*.mp3; do
    sound=$(basename "$source" .mp3)
    file="/usr/lib/Ummka/sounds/$sound.wav"
    test "$(head -c 4 "$file")" = RIFF
    test "$(wc -c < "$file")" -gt 44
done

launcher=/usr/share/applications/Ummka.desktop
dpkg-query -S "$launcher" | grep -Fx "ummka: $launcher"
desktop-file-validate "$launcher"
grep -Fx "Exec=/usr/bin/ummka %u" "$launcher"
grep -Fx StartupNotify=true "$launcher"
test -s /usr/share/icons/hicolor/128x128/apps/ummka.png
# A real window manager handles iconification and focus in the private X11 session.
openbox --sm-disable >"$fixture/openbox.log" 2>&1 &
wm_pid=$!
timeout 15 sh -c 'until xprop -root _NET_SUPPORTING_WM_CHECK | grep -q "window id #"; do sleep .1; done'
gio launch "$launcher"
window=$(timeout 30 xdotool search --sync --onlyvisible --name '^Ummka$' | head -n 1)
test -n "$window"
main_pid=$(xdotool getwindowpid "$window")
test "$(readlink "/proc/$main_pid/exe")" = /usr/bin/ummka
timeout 45 gjs scripts/check-linux-entry-form.js "$main_pid"
# A concurrent launch using a symlink to the same data profile must exit.
ln -s "$XDG_DATA_HOME" "$fixture/alias"
timeout 15 xdotool windowminimize --sync "$window"
XDG_DATA_HOME="$fixture/alias" timeout 20 /usr/bin/ummka
wait_active() {
    timeout 15 sh -s -- "$1" <<'WAIT'
until [ "$(xdotool getactivewindow 2>/dev/null)" = "$1" ]; do sleep .1; done
WAIT
}
wait_active "$window"
test "$(xdotool search --onlyvisible --name '^Ummka$')" = "$window"

# With the other profile in front, each launcher must reactivate only its own window.
mkdir "$fixture/other"
XDG_DATA_HOME="$fixture/other" /usr/bin/ummka "ummka://one.example.test/team/channels/town-square" &
peer_pid=$!
XDG_DATA_HOME="$fixture/other" /usr/bin/ummka "ummka://two.example.test/team/channels/town-square" &
contender_pid=$!
# Both processes start before either has a window. Only one can keep the profile.
timeout 30 sh -s -- "$peer_pid" "$contender_pid" <<'WAIT'
while kill -0 "$1" 2>/dev/null && kill -0 "$2" 2>/dev/null; do sleep .1; done
WAIT
if ! kill -0 "$peer_pid" 2>/dev/null; then
    wait "$peer_pid"
    peer_pid=$contender_pid
else
    wait "$contender_pid"
fi
contender_pid=
peer=$(timeout 30 xdotool search --sync --onlyvisible --all --pid "$peer_pid" --name '^Ummka$' | head -n 1)
test -n "$peer"
test "$peer" != "$window"
timeout 60 gjs scripts/check-linux-entry-form.js "$peer_pid" queued-links
timeout 15 xdotool windowactivate --sync "$peer"
wait_active "$peer"
# An unsupported link must leave the other profile's foreground window alone.
timeout 20 /usr/bin/ummka 'ummka://chat.example.test/team/channels/town-square?unsupported=1'
test "$(xdotool getactivewindow)" = "$peer"
gio launch "$launcher"
wait_active "$window"
XDG_DATA_HOME="$fixture/other" timeout 20 /usr/bin/ummka
wait_active "$peer"
test "$(xdotool search --onlyvisible --name '^Ummka$' | wc -l)" -eq 2
echo "Both profile launchers restored their original windows."

# Preserve an ordinary launch when the previous owner exits during the handoff.
profile_id=$(node -p "require('./src-tauri/tauri.conf.json').identifier")
closing="$fixture/closing"
mkdir -p "$closing/$profile_id"
key=$(printf %s "$(realpath "$closing/$profile_id")" | sha256sum | cut -d' ' -f1)
gjs scripts/check-linux-exiting-profile.js "io.github.muxx.ummka.Profile.p$key" >"$fixture/owner.log" &
closing_pid=$!
timeout 15 sh -s -- "$fixture/owner.log" <<'WAIT'
until grep -qx ready "$1"; do sleep .1; done
WAIT
XDG_DATA_HOME="$closing" /usr/bin/ummka &
contender_pid=$!
restored=$(timeout 30 xdotool search --sync --onlyvisible --all --pid "$contender_pid" --name '^Ummka$' | head -n 1)
test -n "$restored"
wait "$closing_pid"
closing_pid=
wait_active "$restored"
echo "The launcher took over when its previous owner exited."

# Opening the first window did not require a live session bus before profile activation.
DBUS_SESSION_BUS_ADDRESS="unix:path=$fixture/missing-bus" XDG_DATA_HOME="$fixture/standalone" /usr/bin/ummka &
standalone_pid=$!
standalone=$(timeout 30 xdotool search --sync --onlyvisible --all --pid "$standalone_pid" --name '^Ummka$' | head -n 1)
test -n "$standalone"
echo "The first window opened with the session bus unavailable."
