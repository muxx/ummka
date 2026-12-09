#!/bin/sh
# Run on the Docker host. Mattermost is reachable only on the private fixture network.
set -eu
gtk_test=$(realpath "${1:?GTK test executable}")
package=$(realpath "${2:?Debian preview package}")
fixture=$(mktemp -d)
project="ummka-preview-$(openssl rand -hex 6)"
desktop="$project-desktop"
UMMKA_FIXTURE_DB_PASSWORD=$(openssl rand -hex 24)
UMMKA_FIXTURE_GITLAB_SECRET=$(openssl rand -hex 24)
UMMKA_FIXTURE_SERVER_IMAGE=$(sh scripts/contract/mattermost-image.sh 12.1.0)
export UMMKA_FIXTURE_DB_PASSWORD UMMKA_FIXTURE_GITLAB_SECRET UMMKA_FIXTURE_SERVER_IMAGE
compose() { docker compose -p "$project" -f scripts/contract/compatibility/compose.yaml -f "$fixture/tls.yaml" "$@"; }
cleanup() {
    docker rm -f "$desktop" >/dev/null 2>&1 || true
    compose down --volumes
    rm -rf "$fixture"
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP

cat > "$fixture/tls.yaml" <<EOF
services:
  lan:
    image: nginx@sha256:8eb04fe3b385090e9aa02961f77398ad09b6bf33ab07f6669a5bb7acce22c0d3
    depends_on:
      mattermost:
        condition: service_healthy
    volumes:
      - "$PWD/scripts/contract/compatibility/preview-lan.conf:/etc/nginx/nginx.conf:ro"
      - "$fixture/ca.crt:/tls/ca.crt:ro"
      - "$fixture/server.crt:/tls/server.crt:ro"
      - "$fixture/server.key:/tls/server.key:ro"
      - "$fixture/gate:/gate"
  mattermost:
    environment:
      MM_PLUGINSETTINGS_ENABLE: "false"
      MM_SERVICESETTINGS_SITEURL: "https://lan:8065"
      MM_SERVICESETTINGS_CONNECTIONSECURITY: TLS
      MM_SERVICESETTINGS_TLSCERTFILE: /tls/server.crt
      MM_SERVICESETTINGS_TLSKEYFILE: /tls/server.key
    volumes:
      - "$fixture/ca.crt:/tls/ca.crt:ro"
      - "$fixture/server.crt:/tls/server.crt:ro"
      - "$fixture/server.key:/tls/server.key:ro"
EOF
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=Ummka preview test CA' \
    -keyout "$fixture/ca.key" -out "$fixture/ca.crt" 2>/dev/null
openssl req -new -newkey rsa:2048 -nodes -subj '/CN=mattermost' \
    -keyout "$fixture/server.key" -out "$fixture/server.csr" 2>/dev/null
printf '%s\n' 'subjectAltName=DNS:mattermost,DNS:lan' 'extendedKeyUsage=serverAuth' 'basicConstraints=CA:FALSE' > "$fixture/leaf.conf"
openssl x509 -req -in "$fixture/server.csr" -CA "$fixture/ca.crt" -CAkey "$fixture/ca.key" \
    -CAcreateserial -days 1 -extfile "$fixture/leaf.conf" -out "$fixture/server.crt"
# The service runs as a non-root UID. The parent directory is private on the host.
chmod 644 "$fixture/server.key"
mkdir "$fixture/gate"
# Sticky permissions allow the desktop user to remove only its own gate file.
chmod 1777 "$fixture/gate"
compose up -d --wait --wait-timeout 180 lan
password="Aa1!$(openssl rand -hex 20)"
mmctl() { compose exec -T mattermost /mattermost/bin/mmctl --local "$@"; }
mmctl user create --email preview@example.test --username preview --password "$password" --email-verified
mmctl team create --name preview --display-name Preview
mmctl team users add preview preview
mmctl team create --name local --display-name "Local team"
mmctl team users add local preview
mmctl channel create --team preview --name dev-test-group --display-name "Link checks"
mmctl channel users add preview:dev-test-group preview
as_preview() { compose exec -T -e SSL_CERT_FILE=/tls/ca.crt mattermost /mattermost/bin/mmctl --config /tmp/link-check/config "$@"; }
printf '%s' "$password" | as_preview auth login https://lan:8065 --name preview --username preview --password-file /dev/stdin
as_preview post create preview:dev-test-group --message "Link arrival text"
link_post=$(as_preview post list preview:dev-test-group --number 5 --json | node -p "JSON.parse(require('node:fs').readFileSync(0)).find(p => p.message === 'Link arrival text').id")

docker run -d --name "$desktop" -v "$gtk_test:/tmp/gtk-test:ro" -v "$package:/tmp/ummka.deb:ro" \
    -v "$fixture/gate:/gate" -v "$fixture/ca.crt:/usr/local/share/ca-certificates/ummka-test.crt:ro" \
    -v "$PWD/scripts/check-linux-entry-form.js:/tmp/check-entry.js:ro" ubuntu:24.04 sleep infinity >/dev/null
docker exec "$desktop" sh -ec '
    apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends /tmp/ummka.deb xvfb xauth xdotool openbox x11-utils procps dbus-x11 gjs gir1.2-atspi-2.0 at-spi2-core gnome-keyring
    update-ca-certificates
'
docker network connect "${project}_default" "$desktop"
run_stages() {
    docker exec -i --user ubuntu -e PREVIEW_PASSWORD="$password" -e PREVIEW_LINK_POST="$link_post" -e PREVIEW_STAGES="$*" "$desktop" sh -ec '
    export XDG_RUNTIME_DIR=$(mktemp -d) GTK_MODULES=gail:atk-bridge GDK_BACKEND=x11 LANG=C.UTF-8
    exec xvfb-run -a -s "-screen 0 1280x1024x24 -noreset" dbus-run-session -- sh -es
' <<'SESSION'
dbus-update-activation-environment DISPLAY XAUTHORITY XDG_RUNTIME_DIR
if [ "$PREVIEW_STAGES" = sign-in ]; then
    touch /gate/closed
    /tmp/gtk-test password_page::view::tests::maps_password_and_code_at_full_width_without_resizing --exact --ignored > /tmp/gtk.log || { cat /tmp/gtk.log; exit 1; }
    grep -F "1 passed; 0 failed" /tmp/gtk.log
fi
mkdir -m 700 "$XDG_RUNTIME_DIR/keyring"
printf %s preview-keyring | gnome-keyring-daemon --unlock --control-directory="$XDG_RUNTIME_DIR/keyring"
gnome-keyring-daemon --start --components=secrets --control-directory="$XDG_RUNTIME_DIR/keyring"
for stage in $PREVIEW_STAGES; do
    xdotool getdisplaygeometry
    if [ "$stage" = external-links ]; then
        openbox --sm-disable >/tmp/link-wm.log 2>&1 &
        timeout 15 sh -c 'until xprop -root _NET_SUPPORTING_WM_CHECK | grep -q "window id #"; do sleep .1; done'
        gio mime x-scheme-handler/ummka | grep -F 'Ummka.desktop'
        gio open "ummka://lan:8065/preview/pl/$PREVIEW_LINK_POST"
        pid=$(timeout 20 sh -c 'until pid=$(pgrep -r R,S,D -x ummka); do sleep .1; done; printf %s "$pid"')
    else
        /usr/bin/ummka &
        pid=$!
    fi
    trap 'kill "$pid" 2>/dev/null || true' EXIT
    timeout 240 gjs /tmp/check-entry.js "$pid" "$stage"
    if [ "$stage" = external-links ]; then
        window=$(xdotool getactivewindow)
        test "$(xdotool getwindowpid "$window")" = "$pid"
        timeout 15 xdotool windowminimize --sync "$window"
        gio open 'ummka://lan:8065/preview/channels/town-square'
        timeout 60 gjs /tmp/check-entry.js "$pid" restore
        timeout 15 sh -c 'until [ "$(xdotool getactivewindow 2>/dev/null)" = "$1" ]; do sleep .1; done' sh "$window"
        echo 'A system link opened the fixture post and the next link restored the same window.'
    fi
    kill "$pid"
    if [ "$stage" = external-links ]; then
        timeout 15 sh -c 'while pgrep -r R,S,D -x ummka >/dev/null; do sleep .1; done'
    else
        wait "$pid" || test "$?" -eq 143
    fi
    trap - EXIT
done
SESSION
}

# The private network reaches Mattermost but supplies no default route.
docker network disconnect bridge "$desktop"
run_stages sign-in
docker network disconnect "${project}_default" "$desktop"
run_stages saved-teams
docker network connect "${project}_default" "$desktop"
docker network connect bridge "$desktop"
run_stages choose-team restore
run_stages external-links
echo 'The installed package read teams over the LAN, restored them offline, and reopened Town Square.'
