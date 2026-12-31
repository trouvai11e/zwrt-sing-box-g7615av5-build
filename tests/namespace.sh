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
before=$(ip -4 rule)
for round in 1 2; do
    SINGBOX_NO_PRISM_NFT=1 "$@" run -c tests/native.json &
    pid=$!
    trap 'kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true' EXIT
    for _ in {1..24}; do
        if ip -4 rule | grep -q 'lookup 2024'; then break; fi
        kill -0 "$pid" || exit 1
        sleep 0.5
    done
    ip -4 rule
    ip -4 rule | grep -q 'lookup 2024'
    ip route show table 2024 | grep -q 'dev'
    sleep 1
    kill -TERM "$pid"
    wait "$pid"
    trap - EXIT
    [[ $(ip -4 rule) == "$before" ]]
    [[ -z $(ip tuntap show) ]]
    echo "PASS namespace TUN auto_redirect start/stop $round"
done
