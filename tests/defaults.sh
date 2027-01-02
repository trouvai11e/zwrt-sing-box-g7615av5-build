#!/usr/bin/env bash
# Execute rootfs defaults against a synthetic UCI and procd boundary.
set -eu
mkdir -p tmp
work=$(mktemp -d "$PWD/tmp/defaults.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
root=$work/fs
mkdir -p "$root"/{tmp,var/run/prism,etc/init.d,etc/sb-data,usr/share/sing-box-dashboard,usr/libexec/sing-box-zxsec}
log=$work/calls
export root log
export prior=0
uci() {
    echo "$*" >> "$log"
    case "$*" in
        *zte_onu_net_init*) echo "$prior" ;;
        *network.lan.ipaddr*) echo 192.168.10.1 ;;
        *prism.config.enabled*) echo "$enabled" ;;
    esac
}
config_load() { :; }
config_foreach() { "$1" bridge; }
config_get() { printf -v "$1" %s br-lan; }
logger() { echo "$*" >> "$log"; }
jsonfilter() {
    case "$*" in
        *dashboard.path*) echo "$root/usr/share/sing-box-dashboard" ;;
        *dashboard.enabled*) echo true ;;
        *clash_api.external_controller*) echo "$controller" ;;
        *clash_api.secret*) echo "$diagnostic_key" ;;
        *secret*) echo "$key" ;;
        *listen_port*) echo 9095 ;;
        *listen*) echo 192.168.10.1 ;;
        *iproute2_table_index*) echo "$table" ;;
    esac
}
nft() { echo "$guard"; }
procd_open_instance() { echo open >> "$log"; }
procd_set_param() { echo "$*" >> "$log"; }
procd_close_instance() { echo close >> "$log"; }
cat >"$root/etc/init.d/prism" <<'MOCK'
#!/bin/sh
[ "$1" != running ]
MOCK
cat >"$root/usr/libexec/sing-box-zxsec/sing-box" <<'MOCK'
#!/bin/sh
[ -s "$valid" ]
MOCK
chmod +x "$root/etc/init.d/prism" "$root/usr/libexec/sing-box-zxsec/sing-box"
export valid=$work/valid
fix() {
    sed -E -e '/^\. \/lib\/functions.sh/d' -e "s#/(etc|usr|tmp|var)/#$root/\\1/#g" "$1"
}
# Only replace the absolute paths of the shipped scripts in the test copy.
for f in files/etc/uci-defaults/*; do
    fix "$f" > "$work/$(basename "$f")"
done
boot() {
    # shellcheck source=/dev/null
    for f in "$work"/9*; do ( . "$f" ); done
}
prior=1
boot
! grep -Eq 'network\.|mediaurlbase|dhcp\.|hostname|commit system' "$log" || exit 1
prior=0
boot
for key in 'system.@system[0].hostname=Trouvai11e' 'commit system' 'luci.main.mediaurlbase=/luci-static/argon' \
    'network.bridge.ports=lan1' 'network.wan.device=lan1' 'network.wan.proto=dhcp' \
    'network.lan.ipaddr=192.168.10.1' 'dhcp.lan.ra=disabled' 'dhcp.lan.dhcpv6=disabled' 'delete network.wan6'; do
    grep -Fq "$key" "$log"
done
echo 'PASS fresh network defaults and preserved configuration'
fix files/etc/init.d/sb-native > "$work/native"
# shellcheck source=files/etc/init.d/sb-native
. "$work/native"
table=2024
enabled=0
guard='9095 drop'
controller=''
diagnostic_key=''
key='test'
start_service
printf 'fixture\n' > "$PROFILE"
printf 'dashboard\n' > "$root/usr/share/sing-box-dashboard/index.html"
if start_service; then exit 1; fi
printf 'ok\n' > "$valid"
enabled=1
if start_service; then exit 1; fi
table=2024
enabled=0
guard=''
if start_service; then exit 1; fi
guard='9095 drop'
for key in '' '   ' $'\t \r'; do
    if start_service; then echo 'accepted blank native API secret'; exit 1; fi
    test ! -e "$ACTIVE"
done
echo 'PASS native API rejects blank secrets'
key='test'
table=2022
if start_service; then exit 1; fi
table=2024
test ! -e "$ACTIVE"
start_service
test -f "$ACTIVE"
test "$(grep -c '^open$' "$log")" = 1
grep -q SINGBOX_NO_PRISM_NFT "$log"
service_stopped
controller=127.0.0.1:9090
for diagnostic_key in '' '   ' "$key"; do
    if start_service; then echo 'accepted missing or shared Clash secret'; exit 1; fi
    test ! -e "$ACTIVE"
done
diagnostic_key=separate
start_service
test -f "$ACTIVE"
service_stopped
echo 'PASS optional Clash controller requires an independent secret'
table=2022
if start_service; then exit 1; fi
table=2024
test ! -e "$ACTIVE"
echo 'PASS native missing/invalid profile, mutually exclusive Prism, firewall, secret, start and stop'

# Only the built-in paths are managed. Profiles and geodata must survive upgrades.
grep -q '^/etc/sb-data/' files/lib/upgrade/keep.d/sb-native
grep -q 'sb_dashboard_guard' files/etc/nftables.d/70-sb-dashboard.nft
