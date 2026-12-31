#!/bin/bash
set -euo pipefail

# Run in an empty checkout with no installation tools. A missing guard must fail the test.
entry="$PWD/scripts/check-apple-codemagic.sh"
offline="$PWD/scripts/with-macos-offline.sh"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
cd "$stage"
refuse() {
    local status=0
    env -i HOME="$stage" PATH="$stage" "$@" /bin/bash "$entry" ios || status=$?
    [[ $status == 2 ]] || { echo "Expected refusal before setup, got $status" >&2; exit 1; }
}
refuse
refuse CI=true CM_BUILD_DIR="$stage" CM_BUILD_ID=build
refuse CI=true CM_BUILD_DIR="$stage" CM_PROJECT_ID=project
refuse CM_BUILD_DIR="$stage" CM_PROJECT_ID=project CM_BUILD_ID=build
refuse CI=true CM_BUILD_DIR=/ CM_PROJECT_ID=project CM_BUILD_ID=build
ln -s "$stage" node_modules
refuse CI=true CM_BUILD_DIR="$stage" CM_PROJECT_ID=project CM_BUILD_ID=build

# No host tools on PATH. Fail each cleanup step once after a failed test.
ln -s /usr/bin/awk awk
ln -s /usr/bin/true node
cat > route <<'SH'
#!/bin/bash
echo 'interface: en0'
SH
cat > curl <<'SH'
#!/bin/bash
if [[ -e blocked ]]; then
    [[ " $* " != *" --retry "* ]] || : > retried-offline
    exit 7
fi
if [[ ! -e baseline ]]; then
    [[ " $* " == *" --retry 2 "* && " $* " == *" --retry-max-time 15 "* ]] || exit 28
    : > baseline
fi
SH
cat > ./sleep <<'SH'
#!/bin/bash
if [[ $1 != 1 ]]; then exec /bin/sleep 5; fi
SH
cat > sudo <<'SH'
#!/bin/bash
set -eu
fail_once() {
    if [[ $1 == "$FAIL" && ! -e failed ]]; then
        : > failed
        exit 1
    fi
}
case "$*" in
    '/sbin/ifconfig en0 down') : > blocked ;;
    '/sbin/ifconfig en0 up') fail_once up; /bin/rm blocked ;;
    '-n /sbin/pfctl -E') : > token; echo 'Token : 42' ;;
    '-n /sbin/pfctl -a com.apple/ummka-'*' -f -') /bin/cat > blocked ;;
    '-n /sbin/pfctl -a com.apple/ummka-'*' -F rules')
        fail_once flush
        if [[ -e blocked ]]; then /bin/rm blocked; fi ;;
    '-n /sbin/pfctl -X 42') fail_once release; /bin/rm token ;;
    *) exit 99 ;;
esac
SH
chmod +x route curl sleep sudo
for failure in up flush release; do
    id=fixture
    if [[ $failure == up ]]; then id=; fi
    result=0
    env -i PATH="$stage" FAIL="$failure" CM_BUILD_DIR="$stage" CM_BUILD_ID="$id" \
        /bin/bash "$offline" /bin/bash -c '[[ -e blocked ]] && exit 42; exit 98' || result=$?
    [[ $result == 42 && -e failed && -e baseline && ! -e retried-offline && ! -e blocked && ! -e token ]] || exit 1
    rm failed baseline
done
