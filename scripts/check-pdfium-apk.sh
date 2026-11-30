#!/bin/sh
# Verify the isolated Android reader libraries and their shipped license bytes.
set -eu
apk=$1
shift
test "$#" -gt 0
supply=vendor/pdfium-android
webp=vendor/card-webp-android
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
unzip -Z1 "$apk" > "$stage/entries"
if grep -Eq '(^|/)(fpdfview|fpdf_text)\.h$' "$stage/entries"; then
    echo "PDFium C headers should only be present at build time" >&2
    exit 1
fi
for abi do
    printf 'lib/%s/libpdfium.so\n' "$abi"
done | sort > "$stage/expected-libs"
awk -F/ 'NF == 3 && $1 == "lib" && $3 == "libpdfium.so"' "$stage/entries" | sort > "$stage/actual-libs"
diff -u "$stage/expected-libs" "$stage/actual-libs"

awk -F= '$1 == "LICENSE" || $1 ~ /^licenses\// { print $1 }' "$supply/release.properties" > "$stage/notices"
{
    sed 's|^|assets/licenses/pdfium/|' "$stage/notices"
    echo assets/licenses/pdfium/NOTICE.txt
} | sort > "$stage/expected-notices"
awk '/^assets\/licenses\/pdfium\// && !/\/$/' "$stage/entries" | sort > "$stage/actual-notices"
diff -u "$stage/expected-notices" "$stage/actual-notices"

verify_member() {
    expected=$(awk -F= -v key="$3" '$1 == key {print $2}' "$2")
    test -n "$expected"
    unzip -p "$apk" "$1" > "$stage/member"
    printf '%s  %s\n' "$expected" "$stage/member" | shasum -a 256 --check --status
}
while IFS= read -r notice; do
    verify_member "assets/licenses/pdfium/$notice" "$supply/release.properties" "$notice"
done < "$stage/notices"
unzip -p "$apk" assets/licenses/pdfium/NOTICE.txt > "$stage/member"
cmp "$supply/NOTICE.txt" "$stage/member"

sed 's|libpdfium\.so$|libummka_card_webp.so|' "$stage/expected-libs" > "$stage/expected-webp"
awk -F/ 'NF == 3 && $1 == "lib" && $3 == "libummka_card_webp.so"' "$stage/entries" | sort > "$stage/actual-webp"
diff -u "$stage/expected-webp" "$stage/actual-webp"
licenses=assets/licenses/card-webp
printf '%s\n' "$licenses/NOTICE.txt" "$licenses/libwebp-COPYING" "$licenses/libwebp-PATENTS" "$licenses/skcms-LICENSE" | sort > "$stage/expected-licenses"
awk '/^assets\/licenses\/card-webp\// && !/\/$/' "$stage/entries" | sort > "$stage/actual-licenses"
diff -u "$stage/expected-licenses" "$stage/actual-licenses"
verify_member "$licenses/libwebp-COPYING" "$webp/libwebp.sha256" COPYING
verify_member "$licenses/libwebp-PATENTS" "$webp/libwebp.sha256" PATENTS
verify_member "$licenses/skcms-LICENSE" "$webp/skcms.sha256" LICENSE
unzip -p "$apk" "$licenses/NOTICE.txt" > "$stage/member"
cmp "$webp/NOTICE.txt" "$stage/member"
readelf_root="$ANDROID_HOME/ndk/28.2.13676358/toolchains/llvm/prebuilt"
for readelf in "$readelf_root"/*/bin/llvm-readelf; do
    test -x "$readelf"
done
check_segments() {
    case $1 in
        arm64-v8a|x86_64)
            "$readelf" -lW "$stage/member" | awk '$1 == "LOAD" {print $NF}' > "$stage/segments"
            test -s "$stage/segments"
            while IFS= read -r alignment; do
                test "$((alignment))" -ge 16384
            done < "$stage/segments"
            ;;
    esac
}
for abi do
    member="lib/$abi/libpdfium.so"
    verify_member "$member" "$supply/release.properties" "$abi.library"
    unzip -v "$apk" "$member" | awk -v name="$member" '$NF == name && $2 == "Stored" { stored++ } END { exit stored != 1 }'
    "$readelf" -dW "$stage/member" > "$stage/dynamic"
    awk '/\(NEEDED\)/ { gsub(/[][]/, "", $NF); print $NF }' "$stage/dynamic" | sort > "$stage/needed"
    printf '%s\n' libc.so libdl.so libm.so > "$stage/system"
    diff -u "$stage/system" "$stage/needed"
    check_segments "$abi"

    adapter="lib/$abi/libummka_pdf_reader.so"
    unzip -p "$apk" "$adapter" > "$stage/member"
    "$readelf" -dW "$stage/member" | awk '/\(NEEDED\)/ {gsub(/[][]/, "", $NF); print $NF}' | sort > "$stage/needed"
    printf '%s\n' libc.so libdl.so libpdfium.so > "$stage/system"
    diff -u "$stage/system" "$stage/needed"
    "$readelf" --dyn-syms --wide "$stage/member" |
        awk '$7 != "UND" && $8 ~ /^Java_io_github_muxx_ummka_dev_IsolatedPdf_/ { print $8 }' | sort > "$stage/methods"
    for method in close open read render; do
        printf 'Java_io_github_muxx_ummka_dev_IsolatedPdf_%s\n' "$method"
    done > "$stage/expected-methods"
    diff -u "$stage/expected-methods" "$stage/methods"
    check_segments "$abi"

    member="lib/$abi/libummka_card_webp.so"
    unzip -v "$apk" "$member" | awk -v name="$member" '$NF == name && $2 == "Stored" { stored++ } END { exit stored != 1 }'
    unzip -p "$apk" "$member" > "$stage/member"
    "$readelf" -dW "$stage/member" |
        awk '/\(NEEDED\)/ { gsub(/[][]/, "", $NF); if ($NF != "liblog.so") print $NF }' | sort > "$stage/needed"
    # liblog is used for the isolated heap and socket checks in the test APK.
    printf '%s\n' libc.so libdl.so libm.so > "$stage/system"
    diff -u "$stage/system" "$stage/needed"
    "$readelf" --dyn-syms --wide "$stage/member" |
        awk '$5 == "GLOBAL" && $6 == "DEFAULT" && $7 != "UND" && $4 == "FUNC" { print $8 }' > "$stage/methods"
    printf '%s\n' Java_io_github_muxx_ummka_dev_CardWebp_render > "$stage/expected-methods"
    diff -u "$stage/expected-methods" "$stage/methods"
    check_segments "$abi"
done
"$ANDROID_HOME/build-tools/36.0.0/zipalign" -c -P 16 4 "$apk"
