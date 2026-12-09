#!/bin/sh
set -eu

check() {
    dbus-run-session -- sh -es -- "$@" <<'SESSION'
        name=$1
        shift
        "$@" &
        service=$!
        trap "kill $service 2>/dev/null || true" EXIT
        gdbus wait --session --timeout 15 org.freedesktop.Notifications
        cargo test --manifest-path src-tauri/Cargo.toml --locked --lib \
            "rest_ipc::linux_notifications::service_tests::$name" -- --exact --ignored
SESSION
}

check two_recipients_can_replace_read_and_activate_one_post_independently dunst
check recovery_preserves_stalled_receipts_and_accepts_new_delivery gjs scripts/check-linux-notification-stall.js
check quitting_cancels_the_probe_before_withdrawing_a_delivered_card gjs scripts/check-linux-notification-stall.js probe
check quitting_during_withdrawal_spends_one_budget_and_preserves_receipts gjs scripts/check-linux-notification-stall.js
check signout_withdraws_while_the_notification_service_withholds_capabilities gjs scripts/check-linux-notification-stall.js probe
check read_withdrawal_routes_the_click_that_preceded_its_reply gjs scripts/check-linux-notification-stall.js click
