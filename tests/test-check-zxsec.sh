#!/bin/sh
set -eu
check=$(dirname "$0")/check-zxsec.sh
work=$(mktemp -d)
trap 'rm -f "$work/a" "$work/b" "$work/probe" "$work/zx279133-sec" "$work/nnp"; rmdir "$work"' EXIT

# Redirect device paths to fixtures and stop at the secret prompt before curl.
sed 's|/dev/|./|g' "$check" > "$work/probe"
probe() (
    cd "$work"
    sh ./probe </dev/null 2>&1 && exit 1
    [ "$?" -eq 2 ]
)
ln -s /dev/null "$work/zx279133-sec"
output=$(probe)
printf '%s\n' "$output" | grep -Fxq '未检测到设备 ./nnp' || { echo "$output" >&2; exit 1; }
ln -s /dev/null "$work/nnp"
output=$(probe)
if printf '%s\n' "$output" | grep -q '未检测到设备'; then
    echo "$output" >&2
    exit 1
fi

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

# Older firmware counted submissions under npu_elements_synced.
legacy_sample() {
    sample true "$1" "$2" "$3" | sed 's/"npu_elements_submitted":\([0-9]*\),"npu_elements_synced":0/"npu_elements_synced":\1/'
}
reject_mixed() {
    if result=$(sh "$check" --files "$1" "$2"); then
        exit 1
    else
        [ "$?" -eq 2 ]
    fi
    printf '%s\n' "$result" | grep -q '统计口径'
}
legacy_sample 5 5 21 > "$work/b"
reject_mixed "$work/a" "$work/b"
reject_mixed "$work/b" "$work/a"
legacy_sample 1 2 10 > "$work/a"
result=$(sh "$check" --files "$work/a" "$work/b")
printf '%s\n' "$result" | grep -q '未区分提交与安装'
printf '%s\n' "$result" | grep -q '^npu_elements_synced +3$'
printf '%s\n' "$result" | grep -q '增加 11 次'
if printf '%s\n' "$result" | grep -q 'npu_elements_submitted'; then exit 1; fi
if sh "$check" --files "$work/b" "$work/a"; then exit 1; fi
sample true 5 bad 21 > "$work/b"
if sh "$check" --files "$work/b" "$work/b"; then exit 1; fi
echo 'PASS zxsec snapshot checks'
