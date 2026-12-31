#!/bin/sh
set -eu
check=$(dirname "$0")/check-zxsec.sh
work=$(mktemp -d)
trap 'rm -f "$work/a" "$work/b"; rmdir "$work"' EXIT
sample() {
    printf '{"enabled":%s,"disabled_by_env":false,"memory":{"gomemlimit_mib":56},"tls":{"ktls_tx_upgraded":1,"ktls_rx_upgraded":0,"ktls_fallback_pd1":0},"direct_offload":{"elements_synced":%s,"npu_elements_submitted":%s,"npu_elements_synced":0},"dataplane":{"aes_gcm":{"tx":{"hw_ops":%s},"rx":{"hw_ops":2}}}}\n' "$1" "$2" "$3" "$4"
}
sample false 0 0 0 > "$work/a"
sh "$check" --files "$work/a" "$work/a" | grep -q '未启用'
sample true 1 2 10 > "$work/a"
sample true 5 5 21 > "$work/b"
sh "$check" --files "$work/a" "$work/a" | grep -q '未观察到'
result=$(sh "$check" --files "$work/a" "$work/b")
printf '%s\n' "$result" | grep -q '增加 11 次'
printf '%s\n' "$result" | grep -q '^elements_synced +4$'
printf '%s\n' "$result" | grep -q '^npu_elements_submitted +3$'
printf '%s\n' "$result" | grep -q '^npu_elements_synced +0$'
printf '%s\n' "$result" | grep -q '56 MiB'
if sh "$check" --files "$work/b" "$work/a"; then exit 1; fi
if sh "$check" --files /dev/null "$work/a"; then exit 1; fi
echo 'PASS zxsec snapshot checks'
