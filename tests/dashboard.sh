#!/bin/sh
set -eu
core=$(realpath "$1")
ui=$(realpath "$2")
expected=${3:?expected full sing-box version}
test -s "$ui/index.html"
test ! -e "$ui/.etag"
work=$(mktemp -d)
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
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true' EXIT
curl --noproxy '*' --retry 8 --retry-connrefused --retry-delay 1 --max-time 8 -fsS "$url/dashboard/" > "$work/ui.html" || { cat "$work/api.log"; exit 1; }
cmp "$ui/index.html" "$work/ui.html"
printf '\000\000\000\000\000' > "$work/empty"
call() {
    curl --noproxy '*' -fsS --max-time 8 -H 'Content-Type: application/grpc-web+proto' \
      -H 'X-Grpc-Web: 1' -D "$work/headers" "$@" --data-binary "@$work/empty" \
      "$url/daemon.StartedService/GetVersion" > "$work/result"
    cat "$work/headers" "$work/result" > "$work/response"
}
call
grep -aiq 'grpc-status: *16' "$work/response"
call -H 'Authorization: Bearer fixture-only'
grep -aiq 'grpc-status: *0' "$work/response"
grep -aFq -- "$expected" "$work/response"
echo 'PASS Dashboard static files, GetVersion unauthenticated and authenticated'
