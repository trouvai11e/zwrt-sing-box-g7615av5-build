#!/bin/sh
set -eu
core=$(realpath "$1")
ui=$(realpath "$2")
expected=${3:?expected full sing-box version}
test -s "$ui/index.html"
test ! -e "$ui/.etag"
mkdir -p tmp
work=$(mktemp -d "$PWD/tmp/dashboard.XXXXXXXX")
pid=
cleanup() {
    if [ -n "$pid" ]; then
        kill "$pid" 2>/dev/null || true
        wait "$pid" 2>/dev/null || true
    fi
    rm -rf -- "$work"
}
trap cleanup EXIT
port=$((26000 + $$ % 6000))
url="http://127.0.0.1:$port"
jq -n --arg path "$ui" --argjson port "$port" '{
  services:[{type:"api",listen:"127.0.0.1",listen_port:$port,secret:"fixture-only",
    dashboard:{enabled:true,path:$path}}],
  outbounds:[{type:"direct",tag:"direct"}]
}' > "$work/profile.json"
qemu-aarch64 "$core" check -c "$work/profile.json"
qemu-aarch64 "$core" run -c "$work/profile.json" >"$work/api.log" 2>&1 &
pid=$!
curl -q --noproxy '*' --retry 8 --retry-connrefused --retry-delay 1 --max-time 8 -fsS "$url/dashboard/" > "$work/ui.html" || { cat "$work/api.log"; exit 1; }
kill -0 "$pid"
cmp "$ui/index.html" "$work/ui.html"
printf '\000\000\000\000\000' > "$work/empty"
call() {
    status=$1
    shift
    curl -q --noproxy '*' -fsS --max-time 8 -H 'Content-Type: application/grpc-web+proto' \
      -H 'X-Grpc-Web: 1' -D "$work/headers" "$@" --data-binary "@$work/empty" \
      "$url/daemon.StartedService/GetVersion" > "$work/result"
    grep -aiEq "grpc-status: *${status}[[:space:]]*$" "$work/headers" "$work/result"
}
call 16
call 16 -H 'Authorization: Bearer wrong'
call 0 -H 'Authorization: Bearer fixture-only'
# Version.version is protobuf field 1. Other fields may precede it.
node - "$work/result" "$expected" <<'JS'
const assert = require('node:assert/strict');
const response = require('node:fs').readFileSync(process.argv[2]);
const expected = Buffer.from(process.argv[3]);
assert.equal(response[0], 0);
const payload = response.subarray(5, 5 + response.readUInt32BE(1));
const prefix = [0x0a];
let n = expected.length;
while (n > 127) {
    prefix.push((n & 127) | 128);
    n >>>= 7;
}
prefix.push(n);
assert.ok(payload.includes(Buffer.concat([Buffer.from(prefix), expected])));
JS
echo 'PASS Dashboard static files, GetVersion unauthenticated and authenticated'
