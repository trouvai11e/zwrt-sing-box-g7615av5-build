#!/usr/bin/env bash
set -euo pipefail
script=$PWD/ci/build.sh
host=$PWD/ci/host.sh
mkdir -p tmp
work=$(mktemp -d "$PWD/tmp/ci-build.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
cd "$work"
export PATH="$work:$PATH" GITHUB_OUTPUT="$work/output" GITHUB_STEP_SUMMARY="$work/summary"
export GITHUB_SHA=123456789abc0000000000000000000000000000
mkdir -p tmp/input target/release
cat > cargo <<'EOF'
#!/usr/bin/env bash
set -eu
[[ $* == "run --locked --release -- build $expected" ]]
echo "$result"
exit "$rc"
EOF
cat > target/release/zwrt-build <<'EOF'
#!/usr/bin/env bash
[[ $* == "verify $mode $FOLDER" && $FOLDER == "$current" ]] || exit 1
exit "$rc"
EOF
chmod +x cargo target/release/zwrt-build
expect_usage() {
    local status=0
    bash "$@" || status=$?
    [[ $status == 2 ]]
}
expect_usage "$host"
expect_usage "$script"
expect_usage "$script" verify
FOLDER='' expect_usage "$script" verify full
GITHUB_SHA='' expect_usage "$script" sing-box
GITHUB_OUTPUT='' expect_usage "$script" sing-box
GITHUB_STEP_SUMMARY='' expect_usage "$script" full

core=sing-box-linux-arm64-zxsec.gz
echo core > "tmp/input/$core"
for mode in sing-box full; do
    export mode current="dist/$mode-${GITHUB_SHA:0:12}-2" expected=$mode
    if [[ $mode == full ]]; then expected+=' --core-from tmp/input'; fi
    old="${current%-2}-1"
    mkdir -p "$old" "$current"
    echo old > "$old/SHA256SUMS"
    echo new > "$current/SHA256SUMS"
    export result="$current/SHA256SUMS" rc=0
    : > "$GITHUB_OUTPUT"
    if rc=1 bash "$script" "$mode"; then exit 1; fi
    if result="$result"$'\n'"$old/SHA256SUMS" bash "$script" "$mode"; then exit 1; fi
    [[ ! -s $GITHUB_OUTPUT ]]
    bash "$script" "$mode"
    grep -Fxq "folder=$current" "$GITHUB_OUTPUT"
    export FOLDER=$current
    if [[ $mode == full ]]; then cp "tmp/input/$core" "$current/"; fi
    if rc=1 bash "$script" verify "$mode"; then exit 1; fi
    if grep -q '^checksum=' "$GITHUB_OUTPUT"; then exit 1; fi
    if [[ $mode == full ]]; then
        echo corrupt > "$current/$core"
        if bash "$script" verify full > /dev/null; then exit 1; fi
        if grep -q '^checksum=' "$GITHUB_OUTPUT"; then exit 1; fi
        cp "tmp/input/$core" "$current/"
    fi
    bash "$script" verify "$mode"
    grep -Fxq "checksum=$(sha256sum "$current/SHA256SUMS" | cut -d' ' -f1)" "$GITHUB_OUTPUT"
done
echo 'CI artifact handoff tests passed'
