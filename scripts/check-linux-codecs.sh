#!/bin/sh
set -eu

# Mint's graphical installer and gdebi both use apt.debfile, unlike apt-get.
package=$(realpath "${1:?Debian package}")
photos="$PWD/scripts/native-http/fixtures/attachment-images"
check="$PWD/scripts/check-linux-image-readers.sh"
for release in ubuntu:24.04 ubuntu:26.04 debian:13-slim; do
    docker run --rm -i -v "$package:/tmp/ummka.deb:ro" -v "$photos:/photos:ro" \
        -v "$check:/check.sh:ro" \
        ${UMMKA_APT_CACHE:+-v "$UMMKA_APT_CACHE:/ummka-apt"} \
        -v "$PWD/scripts/check-ubuntu-mirror.sh:/tmp/check-ubuntu-mirror.sh:ro" \
        -v "$PWD/scripts/update-ubuntu-apt.sh:/tmp/update-ubuntu-apt.sh:ro" \
        "$release" sh -efs -- "$release" <<'CHECK'
export DEBIAN_FRONTEND=noninteractive
if [ "$1" = debian:13-slim ]; then
    apt-get update -qq --error-on=any
else
    sh /tmp/update-ubuntu-apt.sh -qq
fi
codec=$(apt-cache depends gstreamer1.0-libav | awk '/Depends: libavcodec[0-9]/ { print $2; exit }')
apt-get install -y --no-install-recommends gdebi-core
plan=$(gdebi --apt-line /tmp/ummka.deb)
printf '%s\n' "$plan" | tr ' ' '\n' | grep -Fx "$codec"

apt-get install -y --no-install-recommends libavcodec-extra
plan=$(gdebi --apt-line /tmp/ummka.deb)
# The player still needs its GStreamer plugin. A trailing minus denotes a removal.
printf '%s\n' "$plan" | tr ' ' '\n' | grep -Fx gstreamer1.0-libav
for change in $plan; do
    case "$change" in
        *-|"$codec") echo "Unexpected package change with extra codecs: $change" >&2; exit 1 ;;
    esac
done

# Exercise the installed worker with the extra provider still in place.
apt-get install -y --no-install-recommends --no-remove /tmp/ummka.deb
if [ "$1" != debian:13-slim ]; then
    sh /tmp/update-ubuntu-apt.sh --save
    if [ -d /ummka-apt ]; then sh /tmp/check-ubuntu-mirror.sh seed; fi
fi
sh /check.sh /tmp/frame
# Old libraries can survive an upgrade. Do not select an incompatible ABI.
lib=/usr/lib/x86_64-linux-gnu
if [ "$codec" = libavcodec61 ]; then
    touch "$lib/libjpeg.so.8"
else
    touch "$lib/libavcodec.so.61" "$lib/libavutil.so.59" "$lib/libjpeg.so.62"
fi
case "$codec" in
    libavcodec60|libavcodec61) touch "$lib/libavcodec.so.62" "$lib/libavutil.so.60" ;;
    libavcodec62) touch "$lib/libavcodec.so.60" "$lib/libavutil.so.58" ;;
    *) echo "Unexpected codec package: $codec" >&2; exit 1 ;;
esac
sh /check.sh /tmp/mixed
cmp /tmp/frame.heic /tmp/mixed.heic
cmp /tmp/frame.jpg /tmp/mixed.jpg
if [ "$1" = debian:13-slim ]; then
    # LMDE 7 names Mint in VERSION_CODENAME and its base in DEBIAN_CODENAME.
    printf 'VERSION_CODENAME=gigi\nDEBIAN_CODENAME=trixie\n' > /etc/os-release
    sh /check.sh /tmp/lmde
    cmp /tmp/frame.heic /tmp/lmde.heic
    cmp /tmp/frame.jpg /tmp/lmde.jpg
fi
CHECK
done
