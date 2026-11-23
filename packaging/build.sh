#!/usr/bin/env bash
set -euo pipefail

packaging=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source_dir=$(dirname -- "$packaging")
package_version=$(cat "$packaging/VERSION")
mkdir -p "${1:?Usage: build.sh OUTPUT_DIRECTORY}"
output=$(realpath "$1")
work=$(mktemp -d "$output/.build.XXXXXX")
trap 'rm -rf -- "$work"' EXIT

electron_version=45.4.1
electron_zip="electron-v$electron_version-linux-x64.zip"
electron_digest=e1d077c7a087d7e344350ea0c5cd2b7dc5af3d9bf7979474f38e0fc1a560b875

if [[ -n ${SPIKE_ELECTRON_ZIP:-} ]]; then
  cp -- "$SPIKE_ELECTRON_ZIP" "$work/$electron_zip"
else
  curl --fail --location --retry 2 -o "$work/$electron_zip" \
    "https://github.com/electron/electron/releases/download/v$electron_version/$electron_zip"
fi
printf '%s  %s\n' "$electron_digest" "$work/$electron_zip" | sha256sum --check

root="$work/debian"
runtime="$root/opt/spike-prime-linux"
application="$runtime/resources/app"
mkdir -p "$application"
unzip -q "$work/$electron_zip" -d "$runtime"
mv "$runtime/electron" "$runtime/spike-prime"
install -m 755 "$runtime/chrome-sandbox" "$work/portable-sandbox"
cp -- "$source_dir"/{package.json,package-lock.json} "$application/"
mkdir "$application/src"
cp -- "$source_dir"/src/{main,host,import,projects,usb}.cjs "$application/src/"
npm ci --prefix "$application" --omit=dev --ignore-scripts --no-audit --no-fund --cache "$work/npm"

chmod -R u+rwX,go+rX,go-w "$runtime"

mkdir -p "$root/DEBIAN" "$root/usr/bin" "$root/usr/share/applications" \
  "$root/usr/lib/udev/rules.d"
installed_size=$(du -sk "$root" | cut -f1)
sed -e "s/@PACKAGE_VERSION@/$package_version/g" -e "s/@INSTALLED_SIZE@/$installed_size/g" \
  "$packaging/debian/control" > "$root/DEBIAN/control"
ln -s /opt/spike-prime-linux/spike-prime "$root/usr/bin/spike-prime"
install -m 644 "$packaging/debian/spike-prime-linux.desktop" "$root/usr/share/applications/"
install -m 644 "$packaging/debian/70-spike-prime-linux.rules" "$root/usr/lib/udev/rules.d/"

chmod 4755 "$runtime/chrome-sandbox"
deb="$output/spike-prime-linux_${package_version}_amd64.deb"
dpkg-deb --root-owner-group -Zzstd -z9 --build "$root" "$work/spike.deb"

# A relocatable copy for users who cannot install a system package.
install -m 755 "$work/portable-sandbox" "$runtime/chrome-sandbox"
portable="$output/spike-prime-linux-${package_version}-amd64.run"
cp -- "$packaging/portable.sh" "$work/spike.run"
tar -C "$runtime" -cf - . | gzip -1 >> "$work/spike.run"
chmod 755 "$work/spike.run"
mv -- "$work/spike.deb" "$deb"
mv -- "$work/spike.run" "$portable"
(cd "$output" && sha256sum -- "$(basename "$deb")" "$(basename "$portable")" > SHA256SUMS)
printf '%s\n' "$deb" "$portable"
