#!/usr/bin/env bash
# Called over stdin only inside the disposable, network-isolated test image.
set -euo pipefail
test -f /.dockerenv && test -f /fixtures/second/apt/ummka.sources
export LC_ALL=C DEBIAN_FRONTEND=noninteractive
apt --version
mkdir -p /etc/apt/keyrings /srv/test
cp -r /fixtures/first/apt /fixtures/extra /fixtures/distro /fixtures/foreign /srv/test/
cd /srv/test
mv /etc/apt/sources.list.d/*.sources /tmp/
cp apt/ummka.gpg /etc/apt/keyrings/
cp apt/ummka.pref /etc/apt/preferences.d/
sed 's|https://127.0.0.1/|http://127.0.0.1:17829/|' apt/ummka.sources >/etc/apt/sources.list.d/ummka.sources
echo 'deb [signed-by=/etc/apt/keyrings/ummka.gpg] http://127.0.0.1:17829/extra ./' >/etc/apt/sources.list.d/extra.list
perl -Mstrict -MIO::Socket::INET -e '
    my $server = IO::Socket::INET->new(LocalAddr=>"127.0.0.1", LocalPort=>17829, Listen=>4) or die;
    $|=1;
    open my $ready, ">", "/tmp/ready" or die;
    close $ready;
    while(my $client=$server->accept()) {
        my $req=<$client> || "";
        while (<$client>) {last if /^\r?\n$/}
        my $error = -e "/tmp/http-408" ? "408 Request Timeout" :
                         -e "/tmp/http-429" ? "429 Too Many Requests" : "503 Service Unavailable";
        if ($req =~ m{^CONNECT 127[.]0[.]0[.]1:443 HTTP/}) {
            # Withhold the CONNECT reply until the client times out.
            if (-e "/tmp/http-timeout") { read($client, my $ignored, 1); next }
            if (-e "/tmp/http-reset") {
                $client->sockopt(SO_LINGER, pack("ii", 1, 0)) or die;
                print $client "HTTP/1.1 2";
                next;
            }
            if (-e "/tmp/drop-handshake") {
                print $client "HTTP/1.1 200 Connection established\r\n\r\n";
                # Read the first TLS record, then drop the connection.
                read($client, my $header, 5) == 5 or die;
                read($client, my $body, unpack("x3n", $header));
                next;
            }
            print $client "HTTP/1.1 $error\r\nConnection: close\r\n\r\n";
            next;
        }
        my ($name)=$req =~ m{^GET /((?:apt|extra|foreign|distro|github)/[a-zA-Z0-9._/-]+) HTTP/};
        if (!$name || $name =~ /\.\./ || !-f $name) {
            print "missing $name\n" if $name && $name =~ /[.]deb$/;
            print $client "HTTP/1.0 404 Not Found\r\n\r\n";
            next;
        }
        if ($name eq "github/latest" && -e "/tmp/github-forbidden") {
            print $client "HTTP/1.0 403 Forbidden\r\n\r\n";
            next;
        }
        if (-e "/tmp/index-unavailable" && $name eq "apt/dists/ummka-stable/InRelease") {
            close $client;
            next;
        }
        my $kind = $name eq "apt/dists/ummka-stable/InRelease" ? "index" :
            $name =~ m{^apt/pool/.*[.]deb$} ? "archive" : "";
        if ($kind && -e "/tmp/$kind-error") {
            if (-e "/tmp/http-partial") {
                open my $part, "<", $name or die;
                my $size = -s $part;
                read($part, my $prefix, int($size / 2));
                print $client "HTTP/1.1 200 OK\r\nContent-Length: $size\r\n\r\n", $prefix;
            } else {
                print $client "HTTP/1.0 $error\r\n\r\n";
            }
            next;
        }
        # Apply the hold after the initial dpkg query and before the reply.
        if ($name eq "apt/dists/ummka-stable/InRelease" && unlink "/tmp/hold-on-refresh") {
            system("apt-mark", "hold", "ummka") == 0 or die;
        }
        print "$name\n";
        if ((-e "/tmp/redirect-index" && $name eq "apt/dists/ummka-stable/InRelease") ||
            (-e "/tmp/redirect" && $name =~ m{^apt/pool/.*[.]deb$})) {
            my $target = $name =~ /InRelease$/ ? "same-index" : "same-version.deb";
            print $client "HTTP/1.0 302 Found\r\nLocation: http://localhost:17829/foreign/$target\r\n\r\n";
            next;
        }
        # Stop the first transfer long enough to attempt a normal system upgrade.
        if ($name =~ m{^apt/pool/.*[.]deb$} && -e "/tmp/pause-transfer") {
            open my $signal, ">", "/tmp/in-transfer" or die;
            close $signal;
            for (1..200) { last unless -e "/tmp/pause-transfer"; select undef,undef,undef,0.1 }
        }
        if ($name =~ /\.deb$/) {
            for my $file (glob "/proc/[0-9]*/status") {
                open my $stats, "<", $file or next;
                next unless <$stats> =~ /^Name:\s+http\s*$/;
                while (<$stats>) {print "$name uid=$1\n" if /^Uid:\s+\d+\s+(\d+)/}
            }
        }
        open my $in, "<", $name or die;
        local $/;
        my $body=<$in>;
        if ($name =~ m{^apt/dists/.*/binary-amd64/}) {
            $body .= "x" if -e "/tmp/index-size";
            substr($body, 0, 1) ^= "x" if -e "/tmp/index-hash";
        }
        print $client "HTTP/1.0 200 OK\r\nContent-Length: ".length($body)."\r\n\r\n", $body;
    }
' >/tmp/requests &
server=$!
trap 'kill "$server"' EXIT
until test -f /tmp/ready; do kill -0 "$server"; sleep 0.05; done
update() { apt-get update -qq --error-on=any; }
candidate() { apt-cache policy "$1" | awk '/Candidate:/ {print $2}'; }
update
test "$(candidate ummka)" = 1.0.9
test "$(candidate ummka-apt-foreign)" = '(none)'
# Simulate a user who installed the first DEB before adding the repository.
dpkg -i /fixtures/first/apt/pool/main/ummka_1.0.9_amd64.deb >/dev/null
# Obtain dependencies from a different, trusted system source.
echo 'deb [signed-by=/etc/apt/keyrings/ummka.gpg] file:/srv/test/distro ./' > /etc/apt/sources.list.d/distro.list
update
archive=apt/pool/main/ummka_1.0.10_amd64.deb
# Probe as a regular user with a private list directory. Only the test
# binary accepts this container's loopback HTTP source.
export UMMKA_APT_DIGEST
UMMKA_APT_DIGEST=$(sha256sum < "/fixtures/second/$archive" | cut -d' ' -f1)
check() {
    UMMKA_APT_PROBE="$1" setpriv --reuid=nobody --regid=nogroup --clear-groups \
        /fixtures/probe --ignored --exact repository::tests::inside_offline_container |
        tee /tmp/probe-output | grep -F 'test result: ok. 1 passed' || { cat /tmp/probe-output; return 1; }
}
# The distro lists stay current while only the private Ummka index advances.
test "$(candidate ummka)" = 1.0.9
cp -r /fixtures/second/apt/. apt/
echo 'APT::Default-Release "stable";' > /etc/apt/apt.conf.d/99target
other_requests=$(grep -c '^extra/' /tmp/requests)
check available
test "$(candidate ummka)" = 1.0.9
test "$(grep -c '^extra/' /tmp/requests)" = "$other_requests"
rm /etc/apt/apt.conf.d/99target
update
test "$(candidate ummka)" = 1.0.10
grep -q '/by-hash/SHA256/' /tmp/requests
apt-cache policy ummka | grep '9.0.0 -1'
check_pins() {
    apt-cache policy ummka:amd64 | grep -E '^ +1\.0\.10 +500$'
    apt-cache policy ummka-apt-foreign | grep -E '^ +1\.0\.0 +-1$'
    test "$(candidate ummka-apt-foreign)" = '(none)'
    apt-cache policy ummka-apt-dep | grep -E "^ +1\.0\.0 +$1$"
}
check_pins 500
echo 'APT::Default-Release "stable";' > /etc/apt/apt.conf.d/99target
check_pins 990
check available
rm /etc/apt/apt.conf.d/99target
# A broken mirror must not be able to substitute a DEB of the same size.
printf 'X' | dd of="$archive" bs=1 count=1 conv=notrunc status=none
if (cd /tmp && apt-get download ummka) >/tmp/out 2>&1; then echo 'Accepted modified DEB' >&2; exit 1; fi
grep -iq 'hash sum mismatch' /tmp/out
cp "/fixtures/second/$archive" "$archive"
before=$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)
apt-mark hold ummka >/dev/null
check held
apt -s upgrade >/tmp/held
if grep -q '^Inst ummka ' /tmp/held; then exit 1; fi
test "$(apt-mark showhold)" = ummka
cp /var/lib/dpkg/status /tmp/held-status
apt-mark unhold ummka >/dev/null
echo 'Dir::State::status "/tmp/held-status";' > /etc/apt/apt.conf.d/99status
test "$(dpkg-query -W -f='${db:Status-Want}' ummka)" = install
apt -s upgrade > /tmp/other-status
if grep -q '^Inst ummka ' /tmp/other-status; then exit 1; fi
check conflict
rm /etc/apt/apt.conf.d/99status

touch /tmp/hold-on-refresh
check held
test "$(apt-mark showhold)" = ummka
apt -s upgrade > /tmp/held-during-refresh
if grep -q '^Inst ummka ' /tmp/held-during-refresh; then exit 1; fi
apt-mark unhold ummka >/dev/null

echo 'APT::Cache::Show::Version "2";' > /etc/apt/apt.conf.d/99display
test "$(candidate ummka)" = 1.0.10
check available
rm /etc/apt/apt.conf.d/99display

check_upgrade() {
    (cd / && apt -s upgrade) > /tmp/upgrade
    grep -F "Inst ummka [1.0.9] ($1 " /tmp/upgrade
    check "$2"
}
# apt-cache still sees the update when apt alone disables Packages.
target=Acquire::IndexTargets::deb::Packages::DefaultEnabled
targets=/etc/apt/apt.conf.d/99targets
for program in apt apt-get apt-cache; do
    printf 'Binary::%s::%s "false";\n' "$program" "$target" > "$targets"
    if test "$program" = apt; then
        test "$(candidate ummka)" = 1.0.10
        (cd / && apt -s upgrade) > /tmp/upgrade
        if grep -q '^Inst ummka ' /tmp/upgrade; then exit 1; fi
    fi
    check conflict
    printf 'Binary::%s::%s "true";\n' "$program" "$target" > "$targets"
    check_upgrade 1.0.10 available
done
rm "$targets"

# System caches may be prebuilt. The private check must use its own lists.
cache=/etc/apt/apt.conf.d/zzcache
echo 'Dir::Cache::pkgcache "/tmp/system-cache.bin";' > "$cache"
apt-cache gencaches >/dev/null
echo 'Binary::apt-cache::APT::Cache::Generate "false";' >> "$cache"
sha256sum /tmp/system-cache.bin > /tmp/cache.sha256
check_upgrade 1.0.10 available
sha256sum --check /tmp/cache.sha256
# This creates an empty Binary::apt::Dir parent without moving the lists.
echo 'Binary::apt::Dir::Cache::archives "/tmp/archives";' > "$cache"
check_upgrade 1.0.10 available
# An absolute lists path does not inherit the extended-state file's parent.
echo 'Dir::State::lists "/var/lib/apt/lists";' > "$cache"
echo 'Binary::apt::Dir::State::extended_states "/tmp/extended_states";' >> "$cache"
check_upgrade 1.0.10 available
rm "$cache"

# Ignore files outside APT's selection, but require every active input.
for backup in /etc/apt/preferences.d/{.backup.pref,'bad name.pref',backup.} \
    /etc/apt/sources.list.d/.backup.list /var/lib/apt/lists/backup; do
    install -m 600 /dev/null "$backup"
    check_upgrade 1.0.10 available
    rm "$backup"
done
echo 'Acquire::IndexTargets::deb::Icons::flatMetaKey "icons.tar";' > /etc/apt/apt.conf.d/99icons
icon=$(apt-get indextargets --no-release-info --format "\$(FILENAME) \$(CREATED_BY)" | awk '/_distro_.* Icons$/ {print $1}')
test -n "$icon"
install -m 600 /dev/null "$icon"
check_upgrade 1.0.10 available
rm "$icon" /etc/apt/apt.conf.d/99icons
unused=/var/lib/apt/lists/unused_dists_old_main_binary-amd64_Packages.lz4
ln -s /missing "$unused"
check_upgrade 1.0.10 available
rm "$unused"
for active in /etc/apt/preferences.d/local:pin /etc/apt/sources.list.d/local.list; do
    install -m 600 /dev/null "$active"
    check permissions
    rm "$active"
done
chmod 600 /var/lib/apt/lists/*_distro_*_InRelease
check_upgrade 1.0.10 permissions
chmod 644 /var/lib/apt/lists/*_distro_*_InRelease

# The dependency must already be installed when only the Ummka source is active.
dpkg -i distro/ummka-apt-dep-1.0.0.deb >/dev/null
optional=/etc/apt/apt.conf.d/99optional
for parts in preferencesparts sourceparts; do
    printf 'Dir::Etc::%s "/dev/null";\n' "$parts" > "$optional"
    check conflict
    if test "$parts" = preferencesparts; then
        echo 'Dir::Etc::preferences "/etc/apt/preferences.d/ummka.pref";'
    else
        echo 'Dir::Etc::sourcelist "/etc/apt/sources.list.d/ummka.sources";'
    fi >> "$optional"
    check_upgrade 1.0.10 available
done
rm "$optional"
dpkg -r ummka-apt-dep >/dev/null

# Optional main files can be disabled while the fragments stay active.
for main in /dev/null ""; do
    printf 'Dir::Etc::sourcelist "%s";\n' "$main" > "$optional"
    test "$(candidate ummka)" = 1.0.10
    check_upgrade 1.0.10 available
    printf 'Dir::Etc::preferences "%s";\nDir::Etc::main "%s";\n' "$main" "$main" >> "$optional"
    check_pins 500
    check available
done
rm "$optional"

# A dash can name a real source directory under Dir::Etc.
mkdir /etc/apt/-
cp /etc/apt/sources.list.d/extra.list /etc/apt/-/
other_requests=$(grep -c '^extra/' /tmp/requests)
check available
test "$(grep -c '^extra/' /tmp/requests)" = "$other_requests"
rm /etc/apt/-/extra.list
source_file=/etc/apt/sources.list.d/ummka.sources
key_file=/etc/apt/keyrings/ummka.gpg
pin_file=/etc/apt/preferences.d/ummka.pref
requests=$(wc -l </tmp/requests)
for entry in "$source_file" "$pin_file" "$key_file"; do
    mv "$entry" /tmp/original
    check unconfigured
    ln -s /tmp/original "$entry"
    check invalid
    mv -T /tmp/original "$entry"
    chmod 600 "$entry"
    check permissions
    chmod 644 "$entry"
done
chmod g+w /etc/apt/sources.list.d
check permissions
chmod g-w /etc/apt/sources.list.d
cp "$source_file" /tmp/original
echo 'Trusted: yes' >> "$source_file"
check invalid
sed 's/ummka-stable/stable/' /tmp/original > "$source_file"
check invalid
mv /tmp/original "$source_file"
cp "$pin_file" /tmp/original
sed -i 's/-1/500/' "$pin_file"
check invalid
mv /tmp/original "$pin_file"
cp "$key_file" /tmp/original
echo X >> "$key_file"
check key
mv /tmp/original "$key_file"
test "$(wc -l </tmp/requests)" = "$requests"

mkdir -m 700 /etc/apt/local-policy
echo 'Dir::Etc::preferences "/etc/apt/local-policy/pins";' > /etc/apt/apt.conf.d/99policy
printf 'Package: ummka:amd64\nPin: version 1.0.10\nPin-Priority: -1\n' > /etc/apt/local-policy/pins
test "$(candidate ummka)" = '(none)'
check permissions
# The setting itself can also be hidden from the desktop user.
policy=/etc/apt/apt.conf.d/99policy
chmod 600 "$policy"
test "$(candidate ummka)" = '(none)'
check permissions
chmod 644 "$policy"
cp "$policy" /etc/apt/local-policy/main
echo 'Dir::Etc::main "/etc/apt/local-policy/main";' > "$policy"
test "$(candidate ummka)" = '(none)'
check permissions
sed 's/^/Binary::apt-cache::/' /etc/apt/local-policy/main > "$policy"
echo 'Binary::apt-cache::Dir::Etc "/etc/apt";' >> "$policy"
test "$(candidate ummka)" = '(none)'
check conflict
mv /etc/apt/local-policy/main "$policy"
chmod 755 /etc/apt/local-policy
check conflict
rm /etc/apt/apt.conf.d/99policy
cp "$pin_file" /etc/apt/local-policy/ummka.pref
chmod 700 /etc/apt/local-policy
echo 'Dir::Etc::preferencesparts "/etc/apt/local-policy";' > /etc/apt/apt.conf.d/99policy
test "$(candidate ummka)" = '(none)'
check permissions
rm /etc/apt/apt.conf.d/99policy

# A default priority of 500 can hide a disabled ummka.pref.
mkdir /etc/apt/other-pins
printf 'Package: ummka:amd64\nPin: version 9.0.0\nPin-Priority: -1\n' > /etc/apt/other-pins/distro.pref
echo 'Dir::Etc::preferencesparts "/etc/apt/other-pins";' > "$policy"
test "$(candidate ummka)" = 1.0.10
apt-cache policy ummka:amd64 | grep -E '^ +1\.0\.10 +500$'
test "$(candidate ummka-apt-foreign)" = 1.0.0
check conflict
rm "$policy"
check_pins 500

# A target release can override the general exclusion even with the pin loaded.
echo 'APT::Default-Release "ummka-stable";' > /etc/apt/apt.conf.d/99target
test "$(candidate ummka)" = 1.0.10
test "$(candidate ummka-apt-foreign)" = 1.0.0
check conflict
rm /etc/apt/apt.conf.d/99target

admin_pin=/etc/apt/preferences.d/00-local.pref
for priority in -1 700; do
    printf 'Package: ummka:amd64\nPin: version 1.0.10\nPin-Priority: %s\n' "$priority" > "$admin_pin"
    apt-cache policy ummka:amd64 | grep -E "^ +1\.0\.10 +$priority$"
    check conflict
done
printf 'Package: ummka:amd64\nPin: version 9.0.0\nPin-Priority: 700\n' > "$admin_pin"
test "$(candidate ummka)" = 9.0.0
check conflict
distro_lists=(/var/lib/apt/lists/*_distro_*_Packages*)
test "${#distro_lists[@]}" = 1
distro_list=${distro_lists[0]}
# The plain index selects 9.0.0. The empty gzip copy leaves only the Ummka offer.
plain=${distro_list%_Packages*}_Packages
mv "$distro_list" /tmp/original-list
cp distro/Packages "$plain"
gzip -c </dev/null > "$plain.gz"
test "$(candidate ummka)" = 9.0.0
check conflict
rm "$plain"
test "$(candidate ummka)" = 1.0.10
check available
gzip -c distro/Packages > "$plain.gz"
cp /fixtures/empty.xz "$plain.xz"
# Load after the image defaults that append gzip to the shared list.
order=/etc/apt/apt.conf.d/zzorder
echo 'Acquire::CompressionTypes::Order "xz";' > "$order"
echo 'Binary::apt::Acquire::CompressionTypes::Order "gz";' >> "$order"
test "$(candidate ummka)" = 1.0.10
check_upgrade 9.0.0 conflict
# A per-target order takes precedence over both inherited orders.
echo 'Acquire::IndexTargets::deb::Packages::CompressionTypes "gz xz lz4 uncompressed";' >> "$order"
check_upgrade 9.0.0 conflict
echo 'Acquire::IndexTargets::deb::Packages::CompressionTypes "xz gz lz4 uncompressed";' >> "$order"
test "$(candidate ummka)" = 1.0.10
check available
# The shared list and the binary-specific scalar agree on XZ.
echo '#clear Acquire::CompressionTypes::Order;' > "$order"
echo 'Acquire::CompressionTypes::Order { "xz"; };' >> "$order"
echo 'Binary::apt::Acquire::CompressionTypes::Order "xz";' >> "$order"
test "$(candidate ummka)" = 1.0.10
check available
# APT appends bz2 after xz even when the shared order omits it.
echo 'Binary::apt::Acquire::CompressionTypes::Order "xz,bz2";' >> "$order"
test "$(candidate ummka)" = 1.0.10
check available
rm "$order" "$plain.xz"
rm "$plain.gz"
mv /tmp/original-list "$distro_list"
# Root can follow this list while the desktop user cannot.
mkdir -m 700 /var/lib/apt/private
mv "$distro_list" /var/lib/apt/private/packages
ln -s /var/lib/apt/private/packages "$distro_list"
test "$(candidate ummka)" = 9.0.0
check permissions
mv -T /var/lib/apt/private/packages "$distro_list"
# apt can inherit a different lists directory from its state path.
mkdir /var/lib/apt-other
cp -a /var/lib/apt/lists /var/lib/apt-other/
echo 'Binary::apt::Dir::State "/var/lib/apt-other";' > "$policy"
mv "$distro_list" /tmp/distro-list
test "$(candidate ummka)" = 1.0.10
check_upgrade 9.0.0 conflict
mv /tmp/distro-list "$distro_list"
rm "$policy"
# Shared policy excludes the phased distro build, but apt can override it.
phase=/etc/apt/apt.conf.d/99phasing
echo 'APT::Get::Phase-Policy "true";' > "$phase"
echo 'APT::Get::Never-Include-Phased-Updates "true";' >> "$phase"
test "$(candidate ummka)" = 1.0.10
check available
echo 'Binary::apt::APT::Get::Always-Include-Phased-Updates "true";' >> "$phase"
test "$(candidate ummka)" = 1.0.10
check_upgrade 9.0.0 conflict
rm "$phase"
rm "$admin_pin"

# A second source for the same version is ambiguous even at priority 500.
echo 'deb [signed-by=/etc/apt/keyrings/ummka.gpg] file:/srv/test/apt ummka-stable main' >/etc/apt/sources.list.d/duplicate.list
update
check conflict
rm /etc/apt/sources.list.d/duplicate.list
update

release=apt/dists/ummka-stable/InRelease
for field in Suite Codename; do
    cp "/fixtures/wrong-$field" "$release"
    check invalid
done
for index in undated extended; do
    cp "/fixtures/$index" "$release"
    check invalid
done
# Host minimum lifetimes must never extend the signed deadline.
cp /fixtures/expired "$release"
check key
for key in Acquire::Min-ValidTime Acquire::Min-ValidTime::Ummka Binary::apt-get::Acquire::Min-ValidTime::Ummka; do
    echo "$key \"604800\";" > /etc/apt/apt.conf.d/99lifetime
    check key
done
rm /etc/apt/apt.conf.d/99lifetime
cp "/fixtures/second/$release" "$release"

hooks=(Pre-Invoke Post-Invoke Post-Invoke-Success Post-Invoke-Stats)
{
    echo 'APT::Cmd::Show-Update-Stats "true";'
    for hook in "${hooks[@]}"; do
        printf 'APT::Update::%s { "touch /tmp/unwanted-%s"; };\n' "$hook" "$hook"
    done
} > /etc/apt/apt.conf.d/99check
sha256sum /var/lib/apt/lists/*InRelease >/tmp/system-lists
check available
sha256sum --check /tmp/system-lists
for hook in "${hooks[@]}"; do test ! -f "/tmp/unwanted-$hook"; done
rm /etc/apt/apt.conf.d/99check
test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$before"
apt upgrade -y --no-install-recommends >/tmp/upgrade
test "$(cat /usr/share/ummka/version)" = 1.0.10
test "$(cat /usr/share/ummka-apt-dep/version)" = 1.0.0
test "$(dpkg-query -W -f='${db:Status-Status} ${Version}' ummka)" = 'installed 1.0.10'
test -z "$(dpkg --verify ummka)"
check current
test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$((before + 1))"
grep -q "ummka_1.0.10_amd64.deb uid=$(id -u _apt)$" /tmp/requests
probe() {
    /fixtures/probe --ignored --exact repository::install::tests::inside_offline_container |
        tee /tmp/install-output | grep -F 'test result: ok. 1 passed' || { cat /tmp/install-output; return 1; }
}
UMMKA_APT_PROBE=external probe
# Reset only the synthetic fixtures to test the installer independently.
dpkg --purge ummka ummka-apt-dep >/dev/null
dpkg -i /fixtures/first/apt/pool/main/ummka_1.0.9_amd64.deb >/dev/null
apt-mark hold ummka >/dev/null
UMMKA_APT_PROBE=held probe
apt-mark unhold ummka >/dev/null
# An interrupted system transaction must not run a third-party postinst.
dpkg --unpack /fixtures/ummka-unrelated-1.0.0.deb >/dev/null
UMMKA_APT_PROBE=pending probe
test "$(dpkg-query -W -f='${db:Status-Status}' ummka-unrelated)" = unpacked
test ! -e /tmp/configured-unrelated
dpkg --configure ummka-unrelated >/dev/null
test -e /tmp/configured-unrelated
UMMKA_APT_PROBE=busy probe
echo 'Binary::apt::Dir::Cache::archives "/var/cache/other";' >/etc/apt/apt.conf.d/99cache
UMMKA_APT_PROBE=other-cache probe
rm /etc/apt/apt.conf.d/99cache
# Conversely, an existing system download blocks the helper before its first GET.
UMMKA_APT_PROBE=archive-lock probe &
holder=$!
until test -f /tmp/cache-locked; do kill -0 "$holder"; sleep 0.1; done
UMMKA_APT_PROBE=archive-busy probe
rm /tmp/cache-locked
wait "$holder"
UMMKA_APT_PROBE=changed probe
UMMKA_APT_PROBE=mismatch probe
UMMKA_APT_PROBE=setup-changed probe
test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$((before + 1))"
echo 'deb [signed-by=/etc/apt/keyrings/ummka.gpg] http://localhost:17829/foreign ./' > /etc/apt/sources.list.d/00-foreign.list
update
UMMKA_APT_PROBE=foreign probe
# The approved source first must not allow a fallback to identical bytes.
mv /etc/apt/sources.list.d/{00,zz}-foreign.list
update
mv "$archive" /tmp/unavailable
UMMKA_APT_PROBE=foreign probe
mv /tmp/unavailable "$archive"
mv /etc/apt/sources.list.d/zz-foreign.list /tmp/
distro_file=/etc/apt/sources.list.d/distro.list
update
for stage in policy plan; do
    UMMKA_APT_PROBE="external-$stage" probe
    test "$(cat /usr/share/ummka/version)" = 1.0.10
    dpkg --purge ummka ummka-apt-dep >/dev/null
    dpkg -i /fixtures/first/apt/pool/main/ummka_1.0.9_amd64.deb >/dev/null
done
mv "$distro_file" /tmp/
UMMKA_APT_PROBE=missing-dependency probe
mv /tmp/distro.list "$distro_file"
sed -i 's|file:/srv/test/distro|http://localhost:17829/distro|' "$distro_file"
update
test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$((before + 1))"
touch /tmp/index-unavailable
check network
rm /tmp/index-unavailable
for code in 408 429 503 partial; do
    touch "/tmp/http-$code" /tmp/index-error
    check network
    UMMKA_APT_PROBE=index-unavailable probe
    mv /tmp/index-error /tmp/archive-error
    UMMKA_APT_PROBE=archive-unavailable probe
    rm /tmp/archive-error "/tmp/http-$code"
done
# Use the loopback server as a CONNECT proxy.
source_file=/etc/apt/sources.list.d/ummka.sources
mv "$source_file" /tmp/direct.sources
cp apt/ummka.sources "$source_file"
echo 'Acquire::https::Proxy "http://127.0.0.1:17829/";' > /etc/apt/apt.conf.d/99proxy
echo 'Acquire::https::127.0.0.1::Timeout "2";' >> /etc/apt/apt.conf.d/99proxy
for code in 408 429 503 reset timeout; do
    touch "/tmp/http-$code"
    check network
    UMMKA_APT_PROBE=proxy-archive probe
    rm "/tmp/http-$code"
done
echo 'Acquire::https::CaInfo "/fixtures/root.pem";' >> /etc/apt/apt.conf.d/99proxy
touch /tmp/drop-handshake
check network
UMMKA_APT_PROBE=proxy-archive probe
rm /tmp/drop-handshake /etc/apt/apt.conf.d/99proxy
mv /tmp/direct.sources "$source_file"
for fault in size hash; do
    touch "/tmp/index-$fault"
    check key
    UMMKA_APT_PROBE=invalid-index probe
    rm "/tmp/index-$fault"
done
head -c 128 "/fixtures/second/$release" > "$release"
check key
UMMKA_APT_PROBE=invalid-index probe
cp "/fixtures/second/$release" "$release"
# Serve only an unsigned Release, with previously valid system lists.
mv "$release" /tmp/InRelease
mv apt/dists/ummka-stable/Release.gpg /tmp/Release.gpg
check key
UMMKA_APT_PROBE=invalid-index probe
mv /tmp/InRelease "$release"
mv /tmp/Release.gpg apt/dists/ummka-stable/Release.gpg
# Neither signed indexes nor packages may redirect to a different host.
cp apt/dists/ummka-stable/InRelease foreign/same-index
touch /tmp/redirect-index
check apt
rm /tmp/redirect-index
touch /tmp/redirect
UMMKA_APT_PROBE=redirect-deb probe
rm /tmp/redirect
test "$(grep -c '^foreign/same-' /tmp/requests)" = 0
test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$((before + 2))"
test "$(cat /usr/share/ummka/version)" = 1.0.9
# No GitHub traffic before an explicit request. A live index permits only
# one retry of the same failed archive, never a new candidate.
mkdir -p github/v1.0.10
asset=github/v1.0.10/ummka-linux-amd64.deb
url="http://127.0.0.1:17829/$asset"
digest=$(sha256sum "$archive" | cut -d' ' -f1)
signature=$(awk '/^X-Ummka-Signature: / {print $2}' apt/dists/ummka-stable/main/binary-amd64/Packages)
echo "{\"draft\":false,\"prerelease\":false,\"tag_name\":\"v1.0.10\",\"assets\":[{\"name\":\"ummka-linux-amd64.deb\",\"browser_download_url\":\"$url\",\"digest\":\"sha256:$digest\"}]}" >github/latest
echo "{\"version\":\"1.0.10\",\"platforms\":{\"linux-x86_64\":{\"url\":\"$url\",\"signature\":\"$signature\"}}}" >github/v1.0.10/latest.json
cp "$archive" "$asset"
test "$(grep -c '^github/' /tmp/requests)" = 0
UMMKA_APT_PROBE=github-no-failure probe
touch /tmp/archive-error
UMMKA_APT_PROBE=archive-unavailable probe
apt-mark hold ummka >/dev/null
UMMKA_APT_PROBE=github-held probe
apt-mark unhold ummka >/dev/null
UMMKA_APT_PROBE=github-no-failure probe
test "$(grep -c '^github/' /tmp/requests)" = 0
UMMKA_APT_PROBE=archive-unavailable probe
mv "$asset" /tmp/github-archive
UMMKA_APT_PROBE=github-archive-missing probe
mv /tmp/github-archive "$asset"
UMMKA_APT_PROBE=github-no-failure probe
UMMKA_APT_PROBE=archive-unavailable probe
printf 'X' | dd of="$asset" bs=1 count=1 conv=notrunc status=none
UMMKA_APT_PROBE=github-corrupt probe
cp "$archive" "$asset"
UMMKA_APT_PROBE=github-no-failure probe
UMMKA_APT_PROBE=archive-unavailable probe
UMMKA_APT_PROBE=github-wrong-key probe
test "$(cat /usr/share/ummka/version)" = 1.0.9
mkdir -p github/v1.0.11
truncate -s 256K github/v1.0.11/ummka-linux-amd64.deb
UMMKA_APT_PROBE=github-space probe
rm /tmp/archive-error
mv "$archive" /tmp/missing-package
UMMKA_APT_PROBE=archive-missing probe
UMMKA_APT_PROBE=github-install probe
mv /tmp/missing-package "$archive"
test "$(cat /usr/share/ummka/version)" = 1.0.10
test "$(cat /usr/share/ummka-apt-dep/version)" = 1.0.0
test "$(grep -c "^$asset$" /tmp/requests)" = 3
grep -q "^$asset uid=$(id -u _apt)$" /tmp/requests
touch /tmp/index-error
for lists in cached absent; do
    dpkg --purge ummka ummka-apt-dep >/dev/null
    dpkg -i /fixtures/first/apt/pool/main/ummka_1.0.9_amd64.deb >/dev/null
    if test "$lists" = absent; then rm /var/lib/apt/lists/*_apt_dists_ummka-stable_*; fi
    check network
    cp "$key_file" /tmp/key.orig
    echo X >>"$key_file"
    UMMKA_APT_PROBE=github-invalid probe
    mv /tmp/key.orig "$key_file"
    touch /tmp/github-forbidden
    check github-missing
    rm /tmp/github-forbidden
    mv github/latest /tmp/latest
    check github-missing
    echo '{"draft":false,"prerelease":false,"tag_name":"v1.0.10","assets":[]}' >github/latest
    check github-missing
    sed 's/sha256:[a-f0-9]*/sha256:abc/' /tmp/latest >github/latest
    check github-missing
    mv /tmp/latest github/latest
    check github
    cp github/latest /tmp/latest
    sed -i 's/1[.]0[.]10/1.0.11/g' github/latest
    UMMKA_APT_PROBE=github-changed probe
    mv /tmp/latest github/latest
    UMMKA_APT_PROBE=github-install probe
    test "$(cat /usr/share/ummka/version)" = 1.0.10
done
test "$(grep -c "^$asset$" /tmp/requests)" = 5
rm /tmp/index-error
dpkg --purge ummka ummka-apt-dep >/dev/null
dpkg -i /fixtures/standalone.deb >/dev/null
cp -r /fixtures/first/apt/. apt/
update
touch /tmp/index-error
check github
admin=/etc/apt/preferences.d/00-admin.pref
# The offered version does not appear in the system lists.
for priority in -1 700; do
    printf 'Package: ummka:amd64\nPin: version 1.0.10\nPin-Priority: %s\n' "$priority" >"$admin"
    check github-pinned
    UMMKA_APT_PROBE=github-pinned probe
done
for priority in 1001 -1; do
    printf 'Package: ummka:amd64\nPin: version 1.0.9\nPin-Priority: %s\n' "$priority" >"$admin"
    check github-pinned
    UMMKA_APT_PROBE=github-pinned probe
done
printf 'Package: ummka:amd64\nPin: version 1.0.8\nPin-Priority: 1001\n' >"$admin"
test "$(candidate ummka)" = 1.0.8
check github-pinned
UMMKA_APT_PROBE=github-pinned probe
rm "$admin"
test "$(grep -c "^$asset$" /tmp/requests)" = 5
UMMKA_APT_PROBE=github-late-pin probe
test "$(cat /usr/share/ummka/version)" = 1.0.8
rm "$admin"
UMMKA_APT_PROBE=github-install probe
test "$(cat /usr/share/ummka/version)" = 1.0.10
test "$(grep -c "^$asset$" /tmp/requests)" = 7
cp -r /fixtures/second/apt/. apt/
rm /tmp/index-error
dpkg --purge ummka ummka-apt-dep >/dev/null
dpkg -i /fixtures/first/apt/pool/main/ummka_1.0.9_amd64.deb >/dev/null
update
# The private refresh must reach the new package even with stale system lists.
rm /var/lib/apt/lists/*_apt_dists_ummka-stable_*
cp -r /fixtures/first/apt/. apt/
update
test "$(candidate ummka)" = 1.0.9
cp -r /fixtures/second/apt/. apt/
UMMKA_APT_PROBE=wrong-key probe
test "$(candidate ummka)" = 1.0.9
test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$((before + 3))"
update
test "$(cat /usr/share/ummka/version)" = 1.0.9
test ! -f /usr/share/ummka-apt-dep/version
# The final APT hook must reject a replacement between verification and dpkg.
cat >/etc/apt/apt.conf.d/99probe <<'EOF'
DPkg::Pre-Install-Pkgs { "ln -sf /dev/null $UMMKA_ARCHIVE"; };
EOF
UMMKA_APT_PROBE=replaced probe
test "$(cat /usr/share/ummka/version)" = 1.0.9
test ! -f /usr/share/ummka-apt-dep/version
rm /etc/apt/apt.conf.d/99probe
# An additional preferences fragment changes the candidate during transfer.
touch /tmp/pause-transfer
UMMKA_APT_PROBE=repinned probe &
installer=$!
until test -f /tmp/in-transfer; do kill -0 "$installer"; sleep 0.1; done
printf 'Package: ummka:amd64\nPin: version 1.0.10\nPin-Priority: -1\n' > "$admin_pin"
test "$(candidate ummka)" != 1.0.10
rm /tmp/pause-transfer
wait "$installer"
rm /tmp/in-transfer "$admin_pin"
test "$(cat /usr/share/ummka/version)" = 1.0.9

# Replace a setup file with identical contents after the last preflight.
UMMKA_APT_PROBE=late-setup probe
test "$(cat /usr/share/ummka/version)" = 1.0.9
test ! -f /usr/share/ummka-apt-dep/version

# Leave an unrelated package unpacked between the last audit and APT.
rm /tmp/configured-unrelated
UMMKA_APT_PROBE=late-pending probe
test ! -e /tmp/configured-unrelated
test "$(cat /usr/share/ummka/version)" = 1.0.9
dpkg --configure ummka-unrelated >/dev/null

# An unrelated broken package must not add its own dependency to the upgrade.
dpkg --force-depends -i /fixtures/ummka-broken-1.0.0.deb >/dev/null
test -z "$(dpkg --audit)"
echo 'APT::Get::Fix-Policy-Broken "true";' >/etc/apt/apt.conf.d/99repair
# APT 2 can plan a repair here. Other versions already refuse the upgrade.
if apt-get -s install --only-upgrade ummka:amd64 >/tmp/repair 2>&1; then
    grep -q '^Inst ummka-suggested ' /tmp/repair
else
    grep -qi 'unmet dependencies' /tmp/repair
fi
UMMKA_APT_PROBE=broken probe
test ! -e /usr/share/ummka-suggested/version
test "$(cat /usr/share/ummka/version)" = 1.0.9
rm /etc/apt/apt.conf.d/99repair
dpkg --purge ummka-broken >/dev/null

# Record the real dpkg input and make the shared cache contain same-size junk.
cat >/etc/apt/apt.conf.d/99probe <<'EOF'
APT::Install-Suggests "true";
APT::Install-Recommends-Sections { "ummka-test"; };
DPkg::Pre-Install-Pkgs { "cat >/tmp/paths && sha256sum $UMMKA_ARCHIVE >/tmp/digest"; };
EOF
# An administrator's optional dependencies apply to system upgrades only.
apt-get -s --no-install-recommends install --only-upgrade ummka:amd64=1.0.10 >/tmp/optional
grep -q '^Inst ummka-suggested ' /tmp/optional
truncate -s "$(stat -c %s "$archive")" /var/cache/apt/archives/ummka_1.0.10_amd64.deb
before=$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)
# Only the explicit private refresh may fetch an index.
echo 'APT::Update "true";' >>/etc/apt/apt.conf.d/99probe
indexes=$(grep -c '/InRelease$' /tmp/requests)
# A concurrent package manager must fail before either one fetches a second DEB.
touch /tmp/pause-transfer
UMMKA_APT_PROBE=install probe &
installer=$!
until test -f /tmp/in-transfer; do kill -0 "$installer"; sleep 0.1; done
if timeout 10 apt -o APT::Update=false -y --download-only upgrade >/tmp/competing 2>&1; then exit 1; fi
grep -Fq /var/cache/apt/archives/lock /tmp/competing
rm /tmp/pause-transfer
wait "$installer"
test "$(grep -c '/InRelease$' /tmp/requests)" = "$((indexes + 1))"
test "$(grep '/InRelease$' /tmp/requests | tail -n 1)" = apt/dists/ummka-stable/InRelease
test ! -e /usr/share/ummka-suggested/version
test ! -e /usr/share/ummka-recommended/version
test "$(grep -Ec 'ummka-(suggested|recommended).*\.deb$' /tmp/requests)" = 0
mv /etc/apt/apt.conf.d/99probe /tmp/
test "$(cut -d' ' -f1 /tmp/digest)" = "$(sha256sum "$archive" | cut -d' ' -f1)"
grep -Fxq -- "$(cut -d' ' -f3 /tmp/digest)" /tmp/paths
test "$(cat /usr/share/ummka/version)" = 1.0.10
test "$(cat /usr/share/ummka-apt-dep/version)" = 1.0.0
test "$(cat /usr/share/ummka-unrelated/version)" = 1.0.0
test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$((before + 1))"
test "$(grep -c '^foreign/.*[.]deb$' /tmp/requests)" = 0
test "$(grep '^apt/pool/.*[.]deb uid=' /tmp/requests | tail -n 1)" = "apt/pool/main/ummka_1.0.10_amd64.deb uid=$(id -u _apt)"
test -z "$(dpkg --verify ummka)"
echo 'Unprivileged check, external upgrade and scoped installation passed.'
# The solver sees the dependency but the configured mirror returns 404.
dpkg --purge ummka ummka-apt-dep >/dev/null
dpkg -i /fixtures/first/apt/pool/main/ummka_1.0.9_amd64.deb >/dev/null
dep=ummka-apt-dep-1.0.0.deb
mv "distro/$dep" /tmp/
UMMKA_APT_PROBE=dep-404 probe
UMMKA_APT_PROBE=github-no-failure probe
mv "/tmp/$dep" distro/
test "$(cat /usr/share/ummka/version)" = 1.0.9

# A direct dpkg install satisfies the dependency after the first URI plan.
before=$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)
requests=$(wc -l </tmp/requests)
UMMKA_APT_PROBE=external-dependency probe
mv /tmp/installed-dependency.deb "distro/$dep"
tail -n "+$((requests + 1))" /tmp/requests >/tmp/after-plan
if grep -Fq "$dep" /tmp/after-plan; then exit 1; fi
test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$((before + 1))"
test "$(cat /usr/share/ummka/version)" = 1.0.10
test "$(cat /usr/share/ummka-apt-dep/version)" = 1.0.0
dpkg --purge ummka ummka-apt-dep >/dev/null
dpkg -i /fixtures/first/apt/pool/main/ummka_1.0.9_amd64.deb >/dev/null

# A direct upgrade can complete while the helper verifies downloads.
UMMKA_APT_PROBE=external-stage probe
test "$(cat /usr/share/ummka/version)" = 1.0.10
# Disconnect the signed local mirror after downloads but before dpkg.
dpkg --purge ummka ummka-apt-dep >/dev/null
dpkg -i /fixtures/first/apt/pool/main/ummka_1.0.9_amd64.deb >/dev/null
ln -s distro 'local +repo'
sed -i 's|http://localhost:17829/distro|file:/srv/test/local%20%2brepo|' "$distro_file"
update
UMMKA_APT_PROBE=local-changed probe
test "$(cat /usr/share/ummka/version)" = 1.0.9
test ! -f /usr/share/ummka-apt-dep/version
cp /fixtures/distro/ummka-apt-dep-1.0.0.deb distro/
# System cleanup must not run as part of the scoped upgrade.
apt-mark auto ummka-unrelated >/dev/null
echo 'APT::Get::AutomaticRemove "true";' >/etc/apt/apt.conf.d/99cleanup
apt-get -s autoremove >/tmp/cleanup
grep -q '^Remv ummka-unrelated ' /tmp/cleanup
UMMKA_APT_PROBE=local probe
test "$(cat /usr/share/ummka-unrelated/version)" = 1.0.0
rm /etc/apt/apt.conf.d/99cleanup
mv offline distro
test "$(cat /usr/share/ummka/version)" = 1.0.10
test "$(cat /usr/share/ummka-apt-dep/version)" = 1.0.0
# APT can fall back to another mirror for the same authenticated dependency.
cp -r distro alternate
for mirrors in file:copy copy:file file:file; do
    dpkg --purge ummka ummka-apt-dep >/dev/null
    dpkg -i /fixtures/first/apt/pool/main/ummka_1.0.9_amd64.deb >/dev/null
    echo "deb [signed-by=/etc/apt/keyrings/ummka.gpg] ${mirrors%:*}:/srv/test/distro ./" > "$distro_file"
    echo "deb [signed-by=/etc/apt/keyrings/ummka.gpg] ${mirrors#*:}:/srv/test/alternate ./" >/etc/apt/sources.list.d/zz-alternate.list
    update
    mv "distro/$dep" /tmp/
    apt-get --print-uris -y install --only-upgrade ummka:amd64 >/tmp/plan
    grep -Fq "${mirrors%:*}:/srv/test/distro/./$dep" /tmp/plan
    before=$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)
    UMMKA_APT_PROBE=alternate probe
    test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$((before + 1))"
    test "$(cat /usr/share/ummka/version)" = 1.0.10
    test "$(cat /usr/share/ummka-apt-dep/version)" = 1.0.0
    mv "/tmp/$dep" distro/
    mv offline alternate
done
# Restore the normal mirror for the remaining index checks.
rm /etc/apt/sources.list.d/zz-alternate.list
# Invalid signed metadata must not be accepted, even with usable old lists.
sed -i 's/^Label: Ummka/Label: Other/' apt/dists/ummka-stable/InRelease
check key
if update >/tmp/out 2>&1; then echo 'Accepted modified InRelease' >&2; exit 1; fi
grep -Eiq 'signature|signed|verification' /tmp/out
cp /fixtures/expired apt/dists/ummka-stable/InRelease
check key
if update >/tmp/out 2>&1; then echo 'Accepted expired InRelease' >&2; exit 1; fi
grep -iq 'expired' /tmp/out
echo 'Upgrade, dependency, hold, pin, sandbox, modified DEB, invalid and expired metadata checks passed.'
