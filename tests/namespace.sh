#!/usr/bin/env bash
set -euo pipefail
# Must enter via unshare -Urn. The host network is never used.
[[ $(readlink /proc/self/ns/net) != "$(readlink /proc/1/ns/net)" ]]
[[ $(ip -o link show | wc -l) -eq 1 ]]
ip link set lo up
ip link add br-lan type dummy
ip addr add 192.168.10.1/24 dev br-lan
ip link set br-lan up
ip link add wan type dummy
ip addr add 192.0.2.2/24 dev wan
ip link set wan up
ip route add default via 192.0.2.1 dev wan
table=$(jq -er '.inbounds[] | select(.type=="tun") | .iproute2_table_index' tests/native.json)
has_rule() {
    ip -4 rule | grep -Eq "lookup $table([[:space:]]|$)"
}
before=$(ip -4 rule)
if has_rule; then exit 1; fi
for round in 1 2; do
    "$@" run -c tests/native.json &
    pid=$!
    trap 'kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true' EXIT
    for _ in {1..24}; do
        if has_rule; then break; fi
        kill -0 "$pid" || exit 1
        sleep 0.5
    done
    ip -4 rule
    has_rule
    ip route show table "$table" | grep -q 'dev'
    kill -TERM "$pid"
    wait "$pid"
    trap - EXIT
    [[ $(ip -4 rule) == "$before" ]]
    [[ -z $(ip tuntap show) ]]
    echo "PASS namespace TUN auto_redirect start/stop $round"
done
