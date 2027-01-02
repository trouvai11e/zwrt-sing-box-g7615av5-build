#!/bin/sh
set -eu
check=$(dirname "$0")/check-zxsec.sh
mkdir -p tmp
work=$(mktemp -d "$PWD/tmp/snapshots.XXXXXXXX")
trap 'rm -f "$work/a" "$work/b" "$work/probe" "$work/zx279133-sec"; rmdir "$work"' EXIT

sed 's|/dev/|./|g' "$check" > "$work/probe"
probe() (
    cd "$work"
    sh ./probe </dev/null 2>&1 && exit 1
    [ "$?" -eq 2 ]
)
output=$(probe)
printf '%s\n' "$output" | grep -Fq './zx279133-sec'
ln -s /dev/null "$work/zx279133-sec"
output=$(probe)
if printf '%s\n' "$output" | grep -Fq './zx279133-sec'; then
    echo "$output" >&2
    exit 1
fi

sample() {
    printf '{"enabled":%s,"disabled_by_env":false,"memory":{"gomemlimit_mib":56},"tls":{"ktls_tx_upgraded":%s,"ktls_rx_upgraded":%s,"ktls_fallback_pd1":%s},"dataplane":{"aes_gcm":{"tx":{"hw_ops":%s},"rx":{"hw_ops":%s}}}}\n' "$@"
}
reject() {
    status=0
    sh "$check" --files "$work/a" "$work/b" || status=$?
    [ "$status" -eq 2 ]
}
sample false 0 0 0 0 0 > "$work/a"
result=$(sh "$check" --files "$work/a" "$work/a")
printf '%s\n' "$result" | grep -Fq 'disabled_by_env=false'
sample true 1 2 2 10 2 > "$work/a"
sample true 5 5 3 18 5 > "$work/b"
result=$(sh "$check" --files "$work/a" "$work/a")
printf '%s\n' "$result" | grep -Eq '^SEC [^0-9=]+$'
result=$(sh "$check" --files "$work/a" "$work/b")
printf '%s\n' "$result" | grep -E 'SEC .* 11([^0-9]|$)'
printf '%s\n' "$result" | grep -Fxq 'ktls_tx_upgraded +4'
printf '%s\n' "$result" | grep -Fxq 'ktls_rx_upgraded +3'
printf '%s\n' "$result" | grep -Fxq 'ktls_fallback_pd1 +1'
printf '%s\n' "$result" | grep -q '56 MiB'
: > "$work/b"
reject
sample true 5 5 3 18 1 > "$work/b"
reject
sample true 5 5 1 18 5 > "$work/b"
reject
sample true false 5 3 18 5 > "$work/b"
reject
sample false 5 5 3 18 5 > "$work/b"
reject
echo 'PASS zxsec snapshot checks'
