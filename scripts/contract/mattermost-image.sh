#!/bin/sh
set -eu
case "${1-}" in
    10.10.1) digest=714be7be92339433c4f9c5ff9de6ebe6540247c6e2154889503a734f9bc9a100 ;;
    12.1.0) digest=35927b9c535a9eb74f0e45385d3fe5d8308b16e0464031f157a834da8af3ee73 ;;
    *) echo 'Expected a supported Mattermost fixture version.' >&2; exit 1 ;;
esac
echo "mattermost/mattermost-team-edition@sha256:$digest"
