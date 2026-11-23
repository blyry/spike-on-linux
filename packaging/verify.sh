#!/usr/bin/env bash
set -euo pipefail

packaging=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
output=$(realpath "${1:?Usage: verify.sh OUTPUT_DIRECTORY}")
version=$(cat "$packaging/VERSION")
deb="spike-prime-linux_${version}_amd64.deb"
portable="spike-prime-linux-${version}-amd64.run"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

cd "$output"
sha256sum --check --strict SHA256SUMS
test "$(dpkg-deb --field "$deb" Version)" = "$version"
test "$(dpkg-deb --field "$deb" Architecture)" = amd64
test -x "$portable"

dpkg-deb --fsys-tarfile "$deb" | tar --list --file=- > "$work/debian-files"
archive_line=$(awk '/^__SPIKE_ARCHIVE__$/{print NR + 1; exit}' "$portable")
tail -n +"$archive_line" "$portable" | tar --list --gzip --file=- > "$work/portable-files"

check_application() {
  local files=$1 root=$2
  for file in package.json package-lock.json src/main.cjs src/host.cjs src/import.cjs src/projects.cjs src/usb.cjs; do
    grep -Fxq "$root/$file" "$files"
  done
  if grep -Eq '/resources/app/(platform|upstream)/|\.(dmg|msi|apk|llsp3)$' "$files"; then
    printf 'Unexpected upstream assets in package contents\n' >&2
    return 1
  fi
}
check_application "$work/debian-files" ./opt/spike-prime-linux/resources/app
check_application "$work/portable-files" ./resources/app
