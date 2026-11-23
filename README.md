# SPIKE on Linux

Unofficial amd64 Linux host for the LEGO® Education SPIKE™ 3.6.1 desktop editor. The package contains the Linux host, bundled Electron runtime, and installer importer. On first launch, the importer extracts the editor and lessons from an original macOS installer into the user's app data directory. The Linux host serves the imported files byte-for-byte over loopback and implements the editor's HTTP and WebSocket interfaces.

## Install

On an amd64 Debian or Ubuntu desktop, install the package and open **SPIKE on Linux** from the app menu.

```sh
sudo apt install ./spike-prime-linux_0.9_amd64.deb
spike-prime
```

Choose **Download from LEGO** or **Choose DMG…** on first launch. The importer verifies the SHA-256 of the [original macOS 3.6.1 installer](https://assets.education.lego.com/_/downloads/SPIKE_APP_3_macOS__3.6.1_Global.dmg) before extracting its assets. For unattended local import, pass an existing file with `spike-prime --import-dmg=/path/to/SPIKE.dmg`. Allow about 2 GB of temporary and imported file space during setup. Subsequent launches work offline.

The portable `.run` includes the same app and runtime. Run it as your normal desktop user. It needs 7-Zip (the `7z` command), the standard desktop libraries listed in the Debian package, and working unprivileged user namespaces for Chromium's sandbox.

```sh
chmod +x spike-prime-linux-0.9-amd64.run
./spike-prime-linux-0.9-amd64.run
```

The host stores projects and preferences in the app's Electron user data directory. Choose **File → Open Project…** to import an `.llsp3`. The Debian package grants the active desktop user access to LEGO USB serial devices through udev. Reconnect a hub after installing the package so udev applies the rule.

The Linux host implements USB serial. Physical hub transfers and firmware updates are unverified. Bluetooth, microphone recording, and the editor's **Move To…** command are unimplemented.

## Build

The Linux host and importer live in `src/`. The package builder, Debian files, and portable launcher live in `packaging/`.

```sh
./packaging/build.sh dist
./packaging/verify.sh dist
```

The builder requires Bash, curl, unzip, npm, and dpkg-deb with zstd support. It verifies the pinned Electron archive, stages the Linux implementation and locked dependencies, and writes the Debian package, portable executable, and checksums. Set `SPIKE_ELECTRON_ZIP` to reuse a locally downloaded Electron archive. Building the package takes no LEGO installer or extracted assets.

## Releases

[GitHub Releases](https://github.com/blyry/spike-on-linux/releases) provides the Debian package, portable executable, and `SHA256SUMS`. The **Build Linux packages** workflow can also be run manually from the Actions tab to get the same files as workflow artifacts. Pushing a tag that matches `packaging/VERSION` with a leading `v` builds, verifies, and publishes a release.

The first release is `v0.9` and imports LEGO SPIKE 3.6.1. The tag names the Linux package and the README identifies the compatible LEGO editor.

This project is independent of the LEGO Group. The editor, firmware, and lessons remain subject to the terms provided with LEGO's installer.
