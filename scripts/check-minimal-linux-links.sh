#!/bin/sh
# Run in the minimal desktop's authenticated, disposable D-Bus and X11 session.
set -eu

openbox --sm-disable >/tmp/link-wm.log 2>&1 &
wm=$!
cleanup() {
    for process in ${first:-} ${second:-} ${pid:-} "$wm"; do
        kill "$process" 2>/dev/null || true
    done
}
trap cleanup EXIT
timeout 15 sh -c 'until xprop -root _NET_SUPPORTING_WM_CHECK | grep -q "window id #"; do sleep .1; done'
gio mime x-scheme-handler/ummka | grep -F 'Ummka.desktop'
main_window() {
    timeout 30 xdotool search --sync --onlyvisible --name '^Ummka$' | head -n 1
}
gio open "ummka://lan:8065/preview/pl/$PREVIEW_LINK_POST"
window=$(main_window)
pid=$(xdotool getwindowpid "$window")
timeout 60 gjs /tmp/check-entry.js "$pid" external-links
timeout 15 xdotool windowminimize --sync "$window"
gio open 'ummka://lan:8065/preview/channels/town-square'
timeout 60 gjs /tmp/check-entry.js "$pid" restore
timeout 15 sh -s -- "$window" <<'WAIT'
until [ "$(xdotool getactivewindow 2>/dev/null)" = "$1" ]; do sleep .1; done
WAIT
kill "$pid"
timeout 15 sh -s -- "$window" <<'WAIT'
while xdotool getwindowname "$1" >/dev/null 2>&1; do sleep .1; done
WAIT
pid=
echo 'A permalink focused the target post. The next link restored the original window.'

# A second profile knows the fixture installation but has never signed into it.
# Its two links have distinct outcomes, whichever process wins the registration.
set -- "${XDG_DATA_HOME:-$HOME/.local/share}"/*/installations.sqlite
test "$#" -eq 1
test -f "$1"
registered=$1
export XDG_DATA_HOME
XDG_DATA_HOME=$(mktemp -d)
profile="$XDG_DATA_HOME/$(basename "$(dirname "$registered")")"
mkdir -p "$profile"
sqlite3 "$registered" ".backup '$profile/installations.sqlite'"
/usr/bin/ummka 'ummka://lan:8065/preview/threads' & first=$!
/usr/bin/ummka 'ummka://unknown.example.test/preview/channels/town-square' & second=$!
timeout 30 sh -s -- "$first" "$second" <<'WAIT'
while kill -0 "$1" 2>/dev/null && kill -0 "$2" 2>/dev/null; do sleep .1; done
WAIT
if kill -0 "$first" 2>/dev/null; then
    owner=$first
    wait "$second"
    second=
else
    owner=$second
    wait "$first"
    first=
fi
window=$(main_window)
test "$(xdotool getwindowpid "$window")" = "$owner"
test "$(xdotool search --onlyvisible --name '^Ummka$')" = "$window"
timeout 60 gjs /tmp/check-entry.js "$owner" queued-links
echo 'The known and unknown startup URLs each reached the elected process once.'
