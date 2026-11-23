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
