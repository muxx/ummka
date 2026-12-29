#!/bin/bash
set -euo pipefail

# Run in an empty checkout with no installation tools. A missing guard must fail the test.
entry="$PWD/scripts/check-apple-codemagic.sh"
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
