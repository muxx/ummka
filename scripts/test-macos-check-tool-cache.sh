#!/bin/sh
set -eu

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

checked="$(pwd)/.check-tools"
mkdir -p "$stage/scripts/contract" "$stage/.check-tools" "$stage/bin"
cp Makefile "$stage/"
cp scripts/install-check-tools.sh "$stage/scripts/"
cp scripts/contract/download-verified.sh "$stage/scripts/contract/"
cp -R "$checked/macos-release-inputs" "$stage/.check-tools/"
cat > "$stage/bin/curl" <<'CURL'
#!/bin/sh
printf 'Release download blocked by the offline test.\n' >&2
exit 1
CURL
chmod +x "$stage/bin/curl"
PATH="$stage/bin:$PATH"
export PATH
cd "$stage"

# Seed only the release inputs, as the Actions cache does on a clean runner.
make .check-tools/installed
test -f .check-tools/installed
for tool in actionlint shellcheck trivy jq; do
    test -x ".check-tools/$tool"
    cmp ".check-tools/$tool" "$checked/$tool"
    rm ".check-tools/$tool"
done

rm .check-tools/installed
# Pick the first tool so a failure must precede all executable installation.
set -- .check-tools/macos-release-inputs/actionlint_*.tar.gz
test "$#" -eq 1
input=$1
test -f "$input"
printf 'damaged fixture\n' > "$input"
if make .check-tools/installed > damaged.log 2>&1; then
    echo 'The installer accepted a damaged cache entry.' >&2
    exit 1
fi
grep -Fqx "Downloading ${input##*/}" damaged.log
grep -Fqx 'Release download blocked by the offline test.' damaged.log
test ! -e .check-tools/installed
test ! -e .check-tools/actionlint
printf 'Verified offline installation and refusal of a damaged cached tool.\n'
