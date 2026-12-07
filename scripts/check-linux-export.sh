#!/bin/sh
set -eu

fixture=$(mktemp -d)
compositor=
cleanup() {
    if [ -n "$compositor" ]; then
        kill "$compositor" 2>/dev/null || true
        wait "$compositor" 2>/dev/null || true
    fi
    rm -rf "$fixture"
}
trap cleanup EXIT
export XDG_RUNTIME_DIR="$fixture/run" XDG_CONFIG_HOME="$fixture/config"
export XDG_CACHE_HOME="$fixture/cache" XDG_DATA_HOME="$fixture/data"
export LC_ALL=C.UTF-8 GSETTINGS_BACKEND=memory
mkdir -m 700 "$XDG_RUNTIME_DIR"
GDK_BACKEND=x11 xvfb-run -a dbus-run-session -- timeout 60 cargo test --manifest-path src-tauri/Cargo.toml --locked --lib \
    rest_ipc::file_export::linux_checks::draft_save_uses_gtk_and_keeps_the_selection_scoped -- --ignored --exact

GDK_BACKEND=x11 xvfb-run -a dbus-run-session -- timeout 60 cargo test --manifest-path src-tauri/Cargo.toml --locked --lib \
    device_document::picker::linux_checks::open_and_cancel_local_documents -- --ignored --exact

weston --backend=headless-backend.so --shell=kiosk-shell.so --socket=export-test --idle-time=0 --no-config --log="$fixture/weston.log" &
compositor=$!
for _ in $(seq 1 100); do
    [ -S "$XDG_RUNTIME_DIR/export-test" ] && break
    sleep 0.05
done
if [ ! -S "$XDG_RUNTIME_DIR/export-test" ]; then cat "$fixture/weston.log"; exit 1; fi
GDK_BACKEND=wayland WAYLAND_DISPLAY=export-test dbus-run-session -- timeout 30 cargo test --manifest-path src-tauri/Cargo.toml --locked --lib \
    rest_ipc::file_export::linux_checks::closing_the_wayland_picker_releases_its_parent -- --ignored --exact
GDK_BACKEND=wayland WAYLAND_DISPLAY=export-test dbus-run-session -- timeout 60 cargo test --manifest-path src-tauri/Cargo.toml --locked --lib \
    device_document::picker::linux_checks::open_and_cancel_local_documents -- --ignored --exact
