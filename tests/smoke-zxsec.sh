#!/bin/sh
set -eu
bin=${1:?missing sing-box}
expected=${2:?expected full sing-box version}
core() { qemu-aarch64 "$bin" "$@"; }
mkdir -p tmp
work=$(mktemp -d "$PWD/tmp/smoke.XXXXXXXX")
pid=
cleanup() {
    if [ -n "$pid" ]; then
        kill "$pid" 2>/dev/null || true
        wait "$pid" || true
    fi
    rm -f "$work/full.json" "$work/loop.json" "$work/status.json"
    rmdir "$work"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

version=$(SINGBOX_NO_HW_SEC=1 core version)
printf '%s\n' "$version"
printf '%s\n' "$version" | grep -Fxq "sing-box version $expected"
printf '%s\n' "$version" | grep -q 'linux/arm64'
core api --help >/dev/null
cat > "$work/full.json" <<'JSON'
{
  "outbounds": [
    {"type":"direct","tag":"direct"},
    {"type":"ssh","tag":"ssh","server":"127.0.0.1","server_port":22,"user":"test"},
    {"type":"naive","tag":"naive","server":"127.0.0.1","server_port":443,
     "username":"test","password":"test","tls":{"enabled":true,"server_name":"test.invalid"}},
    {"type":"hysteria2","tag":"hy2","server":"127.0.0.1","server_port":443,
     "password":"test","tls":{"enabled":true,"server_name":"test.invalid"}}
  ]
}
JSON
core check -c "$work/full.json"
echo 'PASS full config'
# Keep test listeners below the Linux ephemeral range used by outbound build traffic.
proxy_port=$((16000 + ($$ % 5000) * 2))
api_port=$((proxy_port + 1))
cat > "$work/loop.json" <<JSON
{
  "inbounds":[{"type":"mixed","listen":"127.0.0.1","listen_port":$proxy_port}],
  "outbounds":[{"type":"direct","tag":"direct"}],
  "experimental":{"clash_api":{"external_controller":"127.0.0.1:$api_port","secret":"local-smoke"}}
}
JSON
qemu-aarch64 "$bin" run -c "$work/loop.json" &
pid=$!
url=http://127.0.0.1:$api_port/zxsec
read_status() {
    curl -q -fsS --max-time 3 -H 'Authorization: Bearer local-smoke' "$@" "$url" > "$work/status.json"
}
read_status --noproxy '*' --retry 8 --retry-delay 1 --retry-connrefused
kill -0 "$pid"
jq -e '.memory.gomemlimit_mib | type == "number"' "$work/status.json" >/dev/null
sh "$(dirname "$0")/check-zxsec.sh" --files "$work/status.json" "$work/status.json"
code=$(curl -q -sS --noproxy '*' --max-time 3 -o /dev/null -w '%{http_code}' "$url")
[ "$code" = 401 ]
echo 'PASS authenticated /zxsec'
read_status --noproxy '' --proxy "http://127.0.0.1:$proxy_port"
jq -e '.ktls_available | type == "boolean"' "$work/status.json" >/dev/null
kill -0 "$pid"
echo 'PASS local HTTP proxy'
