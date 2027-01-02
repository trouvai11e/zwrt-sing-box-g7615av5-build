#!/bin/sh
set -eu
check=$(dirname "$0")/check-zxsec.sh
work=$(mktemp -d)
trap 'rm -f "$work/a" "$work/b" "$work/probe" "$work/zx279133-sec"; rmdir "$work"' EXIT

sed 's|/dev/|./|g' "$check" > "$work/probe"
probe() (
    cd "$work"
    sh ./probe </dev/null 2>&1 && exit 1
    [ "$?" -eq 2 ]
)
output=$(probe)
printf '%s\n' "$output" | grep -Fxq '未检测到设备 ./zx279133-sec' || { echo "$output" >&2; exit 1; }
ln -s /dev/null "$work/zx279133-sec"
output=$(probe)
if printf '%s\n' "$output" | grep -q '未检测到设备'; then
    echo "$output" >&2
    exit 1
fi

sample() {
    printf '{"enabled":%s,"disabled_by_env":false,"memory":{"gomemlimit_mib":56},"tls":{"ktls_tx_upgraded":%s,"ktls_rx_upgraded":%s,"ktls_fallback_pd1":%s},"dataplane":{"aes_gcm":{"tx":{"hw_ops":%s},"rx":{"hw_ops":2}}}}\n' "$1" "$2" "$3" "$4" "$5"
}
sample false 0 0 0 0 > "$work/a"
sh "$check" --files "$work/a" "$work/a" | grep -q '未启用'
sample true 1 0 2 10 > "$work/a"
sample true 5 3 3 21 > "$work/b"
sh "$check" --files "$work/a" "$work/a" | grep -q '未观察到'
result=$(sh "$check" --files "$work/a" "$work/b")
printf '%s\n' "$result" | grep -q '增加 11 次'
printf '%s\n' "$result" | grep -Fxq 'ktls_tx_upgraded +4'
printf '%s\n' "$result" | grep -Fxq 'ktls_rx_upgraded +3'
printf '%s\n' "$result" | grep -Fxq 'ktls_fallback_pd1 +1'
printf '%s\n' "$result" | grep -q '56 MiB'
if sh "$check" --files "$work/b" "$work/a"; then exit 1; fi
if sh "$check" --files /dev/null "$work/a"; then exit 1; fi
sample true 5 3 1 21 > "$work/b"
if sh "$check" --files "$work/a" "$work/b"; then exit 1; fi
sample true bad 3 3 21 > "$work/b"
if sh "$check" --files "$work/b" "$work/b"; then exit 1; fi
echo 'PASS zxsec snapshot checks'
