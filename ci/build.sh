#!/usr/bin/env bash
# A successful builder prints exactly one relative manifest path.
set -euo pipefail
verify=false
if [[ $1 == verify ]]; then
    verify=true
    shift
fi
mode=$1
case $mode in
    full) args=(--core-from tmp/input) ;;
    sing-box) args=() ;;
    *) exit 2 ;;
esac

if "$verify"; then
    folder=${FOLDER:?missing build output}
else
    if [[ $mode == full ]]; then
        printf '### ZWRT firmware\n\n| Stage | Elapsed / count | Result |\n|---|---:|---|\n' >> "$GITHUB_STEP_SUMMARY"
    fi
    manifest=$(cargo run --locked --release -- build "$mode" "${args[@]}")
    folder=${manifest%/SHA256SUMS}
    [[ $manifest == "$folder/SHA256SUMS" ]]
fi
[[ $folder =~ ^dist/${mode}-${GITHUB_SHA:0:12}-[0-9]+$ ]]
[[ -f "$folder/SHA256SUMS" ]]

if "$verify"; then
    target/release/zwrt-build verify "$mode" "$folder"
    if [[ $mode == full ]]; then
        cmp tmp/input/sing-box-linux-arm64-zxsec.gz "$folder/sing-box-linux-arm64-zxsec.gz"
    fi
    checksum=$(sha256sum "$folder/SHA256SUMS")
    echo "checksum=${checksum%% *}" >> "$GITHUB_OUTPUT"
else
    echo "folder=$folder" >> "$GITHUB_OUTPUT"
fi
