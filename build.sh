#!/usr/bin/env bash
set -euo pipefail

source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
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
cp -- "$source_dir"/{package.json,package-lock.json,main.cjs,host.cjs,import.cjs,projects.cjs,usb.cjs} "$application/"
npm ci --prefix "$application" --omit=dev --ignore-scripts --no-audit --no-fund --cache "$work/npm"

chmod -R u+rwX,go+rX,go-w "$runtime"

mkdir -p "$root/DEBIAN" "$root/usr/bin" "$root/usr/share/applications" \
  "$root/usr/lib/udev/rules.d"
cat > "$root/DEBIAN/control" <<CONTROL
Package: spike-prime-linux
Version: 3.6.1-2
Architecture: amd64
Maintainer: PrimeOffline
Section: education
Priority: optional
Installed-Size: $(du -sk "$root" | cut -f1)
Depends: 7zip, libc6 (>= 2.34), libstdc++6, libgcc-s1, libatomic1, libasound2t64 | libasound2, libatk1.0-0t64 | libatk1.0-0, libatk-bridge2.0-0t64 | libatk-bridge2.0-0, libatspi2.0-0t64 | libatspi2.0-0, libcairo2, libcups2t64 | libcups2, libdbus-1-3, libexpat1, libgbm1, libglib2.0-0t64 | libglib2.0-0, libgtk-3-0t64 | libgtk-3-0, libnspr4, libnss3, libpango-1.0-0, libudev1, libx11-6, libxcb1, libxcomposite1, libxdamage1, libxext6, libxfixes3, libxkbcommon0, libxrandr2
Description: Unofficial Linux host for LEGO Education SPIKE Prime
 Runs the SPIKE 3.6.1 editor and lessons after importing LEGO's macOS
 installer on first launch. Includes Chromium and the Linux host.
CONTROL
ln -s /opt/spike-prime-linux/spike-prime "$root/usr/bin/spike-prime"
cat > "$root/usr/share/applications/spike-prime-linux.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=SPIKE on Linux
Exec=spike-prime
Icon=applications-education
Terminal=false
Categories=Education;Development;
DESKTOP
cat > "$root/usr/lib/udev/rules.d/70-spike-prime-linux.rules" <<'UDEV'
SUBSYSTEM=="tty", SUBSYSTEMS=="usb", ATTRS{idVendor}=="0694", TAG+="uaccess"
UDEV

chmod 4755 "$runtime/chrome-sandbox"
deb="$output/spike-prime-linux_3.6.1-2_amd64.deb"
dpkg-deb --root-owner-group -Zzstd -z9 --build "$root" "$work/spike.deb"

# A relocatable copy for users who cannot install a system package.
install -m 755 "$work/portable-sandbox" "$runtime/chrome-sandbox"
portable="$output/spike-prime-linux-3.6.1-2-amd64.run"
cat > "$work/spike.run" <<'RUN'
#!/usr/bin/env bash
set -euo pipefail
if [[ $(uname -m) != x86_64 ]]; then
  echo 'SPIKE Prime requires an x86-64 Linux desktop.' >&2
  exit 1
fi
spike_dir=$(mktemp -d)
trap 'rm -rf -- "$spike_dir"' EXIT
archive_line=$(awk '/^__SPIKE_ARCHIVE__$/{print NR + 1; exit}' "$0")
tail -n +"$archive_line" "$0" | tar -xzf - -C "$spike_dir"
"$spike_dir/spike-prime" "$@"
exit
__SPIKE_ARCHIVE__
RUN
tar -C "$runtime" -cf - . | gzip -1 >> "$work/spike.run"
chmod 755 "$work/spike.run"
mv -- "$work/spike.deb" "$deb"
mv -- "$work/spike.run" "$portable"
(cd "$output" && sha256sum -- "$(basename "$deb")" "$(basename "$portable")" > SHA256SUMS)
printf '%s\n' "$deb" "$portable"
