#!/bin/sh
# Runs inside the installed-package fixture on its private Xvfb display.
set -eu
work=$(mktemp -d)
cat > "$work/sway.conf" <<'SWAY'
output * scale 1.25
default_border none
default_floating_border none
for_window [title="Test file selection"] floating enable, move position 30 55, resize set width 180 height 80
SWAY
WLR_BACKENDS=x11 WLR_RENDERER=pixman sway -c "$work/sway.conf" >"$work/sway.log" 2>&1 &
wm=$!
trap 'kill "$wm" 2>/dev/null || true; rm -rf "$work"' EXIT
while :; do
    set -- "$XDG_RUNTIME_DIR"/wayland-*
    if test -S "$1"; then break; fi
    if ! kill -0 "$wm" 2>/dev/null; then cat "$work/sway.log"; exit 1; fi
    sleep .1
done
WAYLAND_DISPLAY=${1##*/}
set -- "$XDG_RUNTIME_DIR"/sway-ipc.*.sock
export WAYLAND_DISPLAY SWAYSOCK="$1" GDK_BACKEND=wayland

# Keep only drag positions and negotiated actions from the disposable client's protocol trace.
mkfifo "$work/protocol"
grep --line-buffered -E 'wl_data_(device@.*\.(enter|motion)\(|offer@.*\.set_actions\()' "$work/protocol" >"$work/actions" &
WAYLAND_DEBUG=client /usr/bin/ummka "ummka://lan:8065/preview/pl/$PREVIEW_LINK_POST" 2>"$work/protocol" &
app=$!
timeout 45 gjs /tmp/check-entry.js "$app" external-links
echo file > "$work/local.txt"
wait_for_drag() {
    signal=$1
    shift
    attempts=0
    until "$@"; do
        if ! kill -0 "$source_pid" 2>/dev/null || [ "$attempts" -ge 150 ]; then
            echo "Missing $kind drag signal: $signal" >&2
            exit 1
        fi
        attempts=$((attempts + 1))
        sleep .05
    done
}
for kind in files web; do
    start=$(wc -l < "$work/actions")
    gjs /tmp/check-entry.js 0 file-source "$kind" "$work/$kind" "$work/local.txt" &
    source_pid=$!
    timeout 15 sh -c 'until swaymsg -t get_tree | grep -q "Test file selection"; do sleep .1; done'
    # Sway can process the move into the client before GTK has started the
    # drag. Crossing the source threshold must precede entry into the target.
    xdotool mousemove 125 110 mousedown 1
    wait_for_drag press test -e "$work/$kind.pressed"
    xdotool mousemove 155 115
    wait_for_drag start test -e "$work/$kind.started"
    xdotool mousemove 520 545
    if [ "$kind" = files ]; then
        wait_for_drag delivery test -e "$work/files"
        xdotool mousemove 620 615
        wait_for_drag copy grep -Eq 'set_actions\([1-9][0-9]*, 1\)' "$work/actions"
    else
        wait_for_drag request test -e "$work/web.requested"
        xdotool mousemove 525 545
        # The source holds its URI reply. Read only the second offer's motion events.
        attempts=0
        while :; do
            if awk -v start="$start" 'NR <= start { next }
                 /\.enter\(/ {
                     sub(/^.*\.enter\(/, ""); split($0, args, /, /)
                     x=args[3]+0; y=args[4]+0; offer=args[5]; sub(/\).*/, "", offer)
                 }
                 /\.motion\(/ && offer {
                     sub(/^.*\.motion\(/, ""); split($0, args, /, /)
                     # Five display pixels at 125% are four surface coordinates.
                     dx=args[2]-x; dy=args[3]-y
                     moved=(dx > 3 && dx < 5 && dy > -1 && dy < 1)
                 }
                 offer && index($0, offer ".set_actions(") {
                     if ($0 !~ /set_actions\(0, 0\)/) copy=1
                     if (moved) confirmed=1
                 }
                 END { exit (copy ? 1 : confirmed ? 0 : 2) }' "$work/actions"; then
                break
            else
                status=$?
            fi
            if [ "$status" -ne 2 ] || [ "$attempts" -ge 100 ]; then
                echo 'Expected no native drag action while the web URI reply is pending.' >&2
                exit 1
            fi
            attempts=$((attempts + 1))
            sleep .05
        done
        test ! -f "$work/web"
        touch "$work/web.reply"
    fi
    xdotool mousemove 125 110 mouseup 1
    wait_for_drag end test -e "$work/$kind.ended"
    kill "$source_pid"
    wait "$source_pid" || test "$?" -eq 143
    timeout 10 sh -c 'while swaymsg -t get_tree | grep -q "Test file selection"; do sleep .1; done'
done
kill "$app"
wait "$app" || test "$?" -eq 143
echo 'Wayland offered copy for the file and no action while classifying the next link.'
