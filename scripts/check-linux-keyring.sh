#!/bin/sh
set -eu

fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export XDG_CONFIG_HOME="$fixture/config"
export XDG_CACHE_HOME="$fixture/cache" XDG_DATA_HOME="$fixture/data"
mkdir -m 700 "$XDG_DATA_HOME" "$XDG_DATA_HOME/keyrings"
unset GNOME_KEYRING_CONTROL

# The bus has no service activation, so the first process observes a genuinely absent service.
cat > "$fixture/bus.conf" <<'XML'
<busconfig><type>session</type><listen>unix:tmpdir=/tmp</listen>
<policy context="default"><allow send_destination="*"/><allow receive_sender="*"/><allow own="*"/></policy>
</busconfig>
XML
# Start a fresh daemon for the second login using the persisted fixture collection.
for stage in first-login reopen; do
    export XDG_RUNTIME_DIR="$fixture/$stage"
    mkdir -m 700 "$XDG_RUNTIME_DIR" "$XDG_RUNTIME_DIR/keyring"
    dbus-run-session --config-file="$fixture/bus.conf" -- sh -se -- "$stage" <<'SESSION'
phase() {
    UMMKA_KEYRING_PHASE="$1" cargo test --manifest-path src-tauri/Cargo.toml --locked --lib \
        credentials::linux::tests::saved_session_process -- --ignored --exact >"$XDG_RUNTIME_DIR/$1.log" || { cat "$XDG_RUNTIME_DIR/$1.log"; return 1; }
    grep -F "1 passed; 0 failed" "$XDG_RUNTIME_DIR/$1.log" >/dev/null
    echo "Linux keyring: $1 passed"
}
phase absent
printf fixture-unlock | gnome-keyring-daemon --unlock --control-directory="$XDG_RUNTIME_DIR/keyring" >/dev/null
gnome-keyring-daemon --start --components=secrets --control-directory="$XDG_RUNTIME_DIR/keyring" >/dev/null
if [ "$1" = reopen ]; then
    phase remove
    phase confirm
    phase retry-draft-reclamation
    phase retry-partial-signout
    phase conditional-without-item
    phase seed-before-forget
    XDG_CACHE_HOME="$XDG_CACHE_HOME-second" phase forget-without-item
    exit 0
fi
phase seed
phase restore
phase delete-item
phase missing-item
phase confirmed-history-reset
phase fresh-after-removal
phase legacy-fixture
phase upgrade-legacy
phase legacy-before-history
phase interrupt-after-keyring
phase recover-interrupted
phase signout-after-interruption
phase failed-file-retirement
phase signout-owner-cleared
phase signin-after-cleared-owner
(XDG_DATA_HOME="$XDG_DATA_HOME-second"; export XDG_DATA_HOME; phase separate-profile)
ln -s "$XDG_DATA_HOME" "$XDG_RUNTIME_DIR/profile-alias"
(XDG_DATA_HOME="$XDG_RUNTIME_DIR/profile-alias"; export XDG_DATA_HOME; phase alias-profile)
phase conditional
phase race-a & first=$!
phase race-b & second=$!
wait "$first"
wait "$second"
phase rejected-renewal
phase locked
SESSION
done
