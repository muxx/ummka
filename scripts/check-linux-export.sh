#!/bin/sh
set -eu

fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export XDG_RUNTIME_DIR="$fixture/run" XDG_CONFIG_HOME="$fixture/config"
export XDG_CURRENT_DESKTOP=X-Cinnamon LC_ALL=C.UTF-8 GSETTINGS_BACKEND=memory
mkdir -m 700 "$XDG_RUNTIME_DIR"
mkdir -p "$XDG_CONFIG_HOME/xdg-desktop-portal"
printf '[preferred]\ndefault=gtk\n' > "$XDG_CONFIG_HOME/xdg-desktop-portal/portals.conf"
xvfb-run -a dbus-run-session -- timeout 60 cargo test --manifest-path src-tauri/Cargo.toml --locked --lib \
    rest_ipc::file_export::panel::tests::linux_portal_selects_a_file_and_closes_on_cancellation -- --ignored --exact
