#!/bin/sh
set -eu
bin=${1:?missing sing-box}
expected=${2:?expected full sing-box version}
core() { qemu-aarch64 "$bin" "$@"; }
work=$(mktemp -d)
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
core api --help | grep -q 'API service client'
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
SINGBOX_NO_DIRECT_OFFLOAD=1 qemu-aarch64 "$bin" run -c "$work/loop.json" &
pid=$!
url=http://127.0.0.1:$api_port/zxsec
unset http_proxy HTTP_PROXY no_proxy NO_PROXY
read_status() {
    wget -q -T 3 -O - --header='Authorization: Bearer local-smoke' "$url"
}
for delay in 1 1 1 2 2 3; do
    sleep "$delay"
    kill -0 "$pid"
    if read_status | grep -q '"direct_offload"'; then break; fi
done
read_status | grep -q '"memory"'
if [ -f "$(dirname "$0")/check-zxsec.sh" ]; then
    read_status > "$work/status.json"
    sh "$(dirname "$0")/check-zxsec.sh" --files "$work/status.json" "$work/status.json"
fi
if wget -q -T 3 -O /dev/null "$url"; then
    echo 'Unexpected access without a token' >&2
    exit 1
fi
echo 'PASS authenticated /zxsec'
export http_proxy=http://127.0.0.1:$proxy_port
read_status | grep -q '"ktls_available"'
kill -0 "$pid"
echo 'PASS local HTTP proxy'
