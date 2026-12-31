#!/bin/sh
set -eu

snapshot() {
    printf 'header = "Authorization: Bearer %s"\n' "$secret" |
        curl -q -fsS --noproxy '*' --max-time 5 --config - "http://127.0.0.1:$port/zxsec"
}

case ${1:-} in
    --files)
        [ "$#" -eq 3 ] || { echo 'usage: --files before.json after.json' >&2; exit 2; }
        first=$(cat "$2")
        second=$(cat "$3")
        ;;
    *)
        port=${1:-9090}
        delay=${2:-15}
        case $port in ''|*[!0-9]*) exit 2;; esac
        case $delay in ''|*[!0-9]*) exit 2;; esac
        [ "$port" -ge 1 ] && [ "$port" -le 65535 ] && [ "$delay" -ge 1 ] || exit 2
        for device in /dev/zx279133-sec /dev/nnp; do
            [ -c "$device" ] || echo "未检测到设备 $device" >&2
        done
        echo '从标准输入读取独立的 Clash API 密钥。' >&2
        IFS= read -r secret || exit 2
        case $secret in *'"'*|*'\'*|*[[:cntrl:]]*) echo '密钥包含不支持的字符' >&2; exit 2;; esac
        first=$(snapshot)
        echo "已取得初始值。请在接下来的 $delay 秒内产生测试流量。" >&2
        sleep "$delay"
        second=$(snapshot)
        ;;
esac

# The Go endpoint emits one numeric hw_ops field per algorithm and direction.
printf '%s\n' "$first" '---' "$second" | awk '
function field(key,   pattern, value) {
    pattern = "\"" key "\":(true|false|[0-9]+)[,}]"
    if (!match(doc, pattern)) { print "缺少或无法解析字段 " key; exit 2 }
    value = substr(doc, RSTART + length(key) + 3, RLENGTH - length(key) - 4)
    return value
}
function loadsample(n,    s, i, key, v) {
    doc = json[n]
    gsub(/[[:space:]]/, "", doc)
    if (doc !~ /^\{.*\}$/ || doc !~ /"dataplane":\{/) { print "无效的 zxsec 快照"; exit 2 }
    enabled[n] = field("enabled")
    disabled[n] = field("disabled_by_env")
    mem[n] = field("gomemlimit_mib")
    submitted[n] = (doc ~ /"npu_elements_submitted":/)
    if (n == 2 && submitted[1] != submitted[2]) {
        print "NNP 统计口径发生变化，请使用同一格式的快照"; exit 2
    }
    keys=split("ktls_tx_upgraded ktls_rx_upgraded ktls_fallback_pd1 elements_synced",names," ")
    if (submitted[n]) names[++keys]="npu_elements_submitted"
    names[++keys]="npu_elements_synced"
    for (i = 1; i <= keys; i++) {
        key = names[i]
        v = field(key)
        if (v !~ /^[0-9]+$/) { print "计数器格式错误"; exit 2 }
        counts[n,key] = v + 0
    }
    s = doc
    while (match(s, /"hw_ops":[0-9]+[,}]/)) {
        hw[n,++num[n]] = substr(s,RSTART+9,RLENGTH-10) + 0
        s = substr(s,RSTART+RLENGTH)
    }
    if (!num[n]) { print "缺少硬件计数"; exit 2 }
}
BEGIN { sample=1 }
/^---$/ { sample++; next }
{ json[sample] = json[sample] $0 }
END {
    loadsample(1); loadsample(2)
    if (enabled[1]!=enabled[2] || disabled[1]!=disabled[2] || num[1]!=num[2]) {
        print "状态或统计结构发生变化，请重新采样"; exit 2
    }
    for (i=1;i<=num[1];i++) {
        if (hw[2,i]<hw[1,i]) reset=1
        delta+=hw[2,i]-hw[1,i]
    }
    for (i=1;i<=keys;i++) if (counts[2,names[i]]<counts[1,names[i]]) reset=1
    if (reset) { print "计数回退，可能重启或清零，请重新采样"; exit 2 }
    if (enabled[2]!="true") print "SEC 未启用，disabled_by_env=" disabled[2]
    else if (!delta) print "SEC 已启用，本次未观察到硬件操作增长"
    else printf "SEC 硬件操作增加 %.0f 次\n", delta
    if (!submitted[2]) print "旧版 NNP 计数未区分提交与安装"
    for (i=1;i<=keys;i++) printf "%s +%.0f\n",names[i],counts[2,names[i]]-counts[1,names[i]]
    print "Go 内存软目标 " mem[2] " MiB"
}'
