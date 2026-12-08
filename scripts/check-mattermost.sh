#!/bin/sh
set -eu

case "${1-}" in
    10.10.1) digest=714be7be92339433c4f9c5ff9de6ebe6540247c6e2154889503a734f9bc9a100 ;;
    12.1.0) digest=35927b9c535a9eb74f0e45385d3fe5d8308b16e0464031f157a834da8af3ee73 ;;
    *) echo 'Expected a supported Mattermost fixture version.' >&2; exit 1 ;;
esac
project="ummka-history-$(openssl rand -hex 8)"
UMMKA_FIXTURE_DB_PASSWORD=$(openssl rand -hex 24)
UMMKA_FIXTURE_GITLAB_SECRET=$(openssl rand -hex 24)
export UMMKA_FIXTURE_DB_PASSWORD UMMKA_FIXTURE_GITLAB_SECRET
export UMMKA_FIXTURE_SERVER_IMAGE="mattermost/mattermost-team-edition@sha256:$digest"
compose() {
    docker compose -p "$project" -f scripts/contract/compatibility/compose.yaml "$@"
}
compose config -q
sources=$(mktemp)
trap 'rm -f "$sources"; compose down --volumes' EXIT
trap 'exit 1' HUP INT TERM
# Snapshot the generated bindings and probe together. A macOS shared mount can
# expose an old file length to Node's module loader after a binding is replaced.
# The probe has an internal network. Include the lockfile-installed, platform-neutral
# dependencies imported by the published-post and outgoing mention parsers.
COPYFILE_DISABLE=1 tar -cf "$sources" package.json src vendor scripts/contract/compatibility/*.ts \
    node_modules/marked node_modules/entities
compose up -d --wait --wait-timeout 180 database images gitlab mattermost
# An inert custom role lets the probe verify that changing scheme roles keeps explicit roles.
compose exec -T database psql -U ummka -d mattermost -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO roles (id, name, displayname, description, createat, updateat, deleteat, permissions, schememanaged, builtin)
VALUES (repeat('f', 26), 'fixture_channel_member', 'Fixture channel member', '', 1, 1, 0, '', false, false);
SQL
compose run --rm --no-deps -T probe sh -ec "tar -xf - && exec node scripts/contract/compatibility/history.ts '$1'" <"$sources"
