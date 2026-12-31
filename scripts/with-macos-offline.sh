#!/bin/bash
set -euo pipefail

# Only disposable CI hosts may change connectivity.
node scripts/webview-check/macos-environment.ts
interface=$(route -n get default | awk '/interface:/ {print $2}')
test -n "$interface"
network_available() {
    curl --head --silent --show-error --output /dev/null "$@" https://github.com/robots.txt
}
# Only the online baseline may retry a transient timeout. Each isolation
# probe below must still fail on its first successful external request.
network_available --max-time 5 --retry 2 --retry-max-time 15
if [[ -n ${CM_BUILD_ID:-} ]]; then
    # Taking down the interface also disconnects Codemagic's control session.
    # Refuse new external connections for the build user in a private PF anchor.
    [[ ${CM_BUILD_DIR:-} -ef . && $interface =~ ^en[0-9]+$ ]] || exit 2
    anchor="com.apple/ummka-$$"
    pf() { sudo -n /sbin/pfctl "$@"; }
    token=$(pf -E 2>&1 | awk '/Token/ {print $NF}')
    [[ $token =~ ^[0-9]+$ ]] || exit 1
    reconnect() {
        # Flush only this anchor. Release our enable reference last so a
        # retry after a transient flush or release error is safe.
        pf -a "$anchor" -F rules && pf -X "$token"
    }
    disconnect() {
        pf -a "$anchor" -f - <<EOF
block return out quick on $interface proto tcp from any to any user $UID flags S/SA
block return out quick on $interface proto udp from any to any user $UID
EOF
    }
    timeout=90
else
    reconnect() { sudo /sbin/ifconfig "$interface" up; }
    disconnect() { sudo /sbin/ifconfig "$interface" down; }
    timeout=40
fi
recover() {
    reconnect || { sleep 1; reconnect; }
}
(sleep "$timeout"; recover) > /dev/null 2>&1 &
watchdog=$!
restore() {
    # A failed EXIT trap cannot run again. Keep the watchdog until recovery.
    recover || return 1
    kill "$watchdog" 2>/dev/null || true
    wait "$watchdog" 2>/dev/null || true
}
trap restore EXIT
disconnect
if network_available --max-time 3 2>/dev/null; then
    echo 'The runner still has network access.' >&2
    exit 1
fi
"$@"
if ! kill -0 "$watchdog" 2>/dev/null || network_available --max-time 2 2>/dev/null; then
    echo 'Network isolation ended before the check finished.' >&2
    exit 1
fi
restore
trap - EXIT
for attempt in {1..6}; do
    network_available --max-time 4 && exit 0
    test "$attempt" -lt 6 || exit 1
    sleep 1
done
