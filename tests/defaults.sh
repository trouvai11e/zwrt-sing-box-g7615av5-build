#!/usr/bin/env bash
set -eu
mkdir -p tmp
work=$(mktemp -d "$PWD/tmp/defaults.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
root=$work/fs
mkdir -p "$root"/{tmp,etc/sb-data,usr/share/sing-box-dashboard,usr/libexec/sing-box-zxsec}
log=$work/calls
export root log
export prior=0
uci() {
    if [[ $1 == -q ]]; then shift; fi
    if [[ $1 != get ]]; then echo "$*" >> "$log"; fi
    case "$*" in
        *zte_onu_net_init*) echo "$prior" ;;
        *network.lan.ipaddr*) echo 192.168.10.1 ;;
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
nft() {
    [[ $* == 'list chain inet fw4 sb_dashboard_guard' && $guard == present ]] &&
        cat files/etc/nftables.d/70-sb-dashboard.nft
}
procd_open_instance() { echo open >> "$log"; }
procd_set_param() { echo "$*" >> "$log"; }
procd_close_instance() { echo close >> "$log"; }
cat >"$root/usr/libexec/sing-box-zxsec/sing-box" <<'MOCK'
#!/bin/sh
[ -s "$valid" ]
MOCK
chmod +x "$root/usr/libexec/sing-box-zxsec/sing-box"
export valid=$work/valid
fix() {
    sed -E -e '/^\. \/lib\/functions.sh/d' -e "s#/(etc|usr|tmp|var)/#$root/\\1/#g" "$1"
}
for f in files/etc/uci-defaults/*; do
    fix "$f" > "$work/$(basename "$f")"
done
boot() {
    # shellcheck source=/dev/null
    for f in "$work"/9*; do ( . "$f" ); done
}
prior=1
boot
test ! -s "$log"
prior=0
boot
for key in 'set system.@system[0].hostname=Trouvai11e' 'commit system' 'set luci.main.mediaurlbase=/luci-static/argon' \
    'del_list network.bridge.ports=lan1' 'set network.wan.device=lan1' 'set network.wan.proto=dhcp' \
    'set dhcp.lan.dhcpv4=server' 'set dhcp.lan.ndp=disabled' 'set network.wan.ipv6=0' \
    'set network.lan.ipaddr=192.168.10.1' 'set dhcp.lan.ra=disabled' 'set dhcp.lan.dhcpv6=disabled' \
    'delete network.wan6' 'commit network' 'commit dhcp' 'commit luci'; do
    grep -Fxq "$key" "$log"
done
echo 'PASS fresh network defaults and preserved configuration'
fix files/etc/init.d/sb-native > "$work/native"
# shellcheck source=files/etc/init.d/sb-native
. "$work/native"
table=2024
guard=present
controller=''
diagnostic_key=''
key='test'
start_service
printf 'fixture\n' > "$PROFILE"
if start_service; then exit 1; fi
printf 'dashboard\n' > "$root/usr/share/sing-box-dashboard/index.html"
if start_service; then exit 1; fi
printf 'ok\n' > "$valid"
guard=''
if start_service; then exit 1; fi
guard=present
for key in '' '   ' $'\t \r'; do
    if start_service; then echo 'accepted blank native API secret'; exit 1; fi
done
echo 'PASS native API rejects blank secrets'
key='test'
for table in '' 0 2022 2023 invalid; do
    if start_service; then exit 1; fi
done
table=2024
if grep -qx open "$log"; then exit 1; fi
start_service
test "$(grep -c '^open$' "$log")" = 1
grep -Fxq "command $BIN run -D $DATA -c $PROFILE" "$log"
grep -Fxq "file $PROFILE" "$log"
grep -Eq '^respawn( |$)' "$log"
controller=0.0.0.0:9090
diagnostic_key=separate
if start_service; then exit 1; fi
controller=127.0.0.1:9090
for diagnostic_key in '' '   ' "$key"; do
    if start_service; then echo 'accepted missing or shared Clash secret'; exit 1; fi
done
test "$(grep -c '^open$' "$log")" = 1
diagnostic_key=separate
start_service
test "$(grep -c '^open$' "$log")" = 2
test "$(grep -c '^close$' "$log")" = 2
echo 'PASS optional Clash controller requires an independent secret'
echo 'PASS native profile, firewall, secret and procd registration'

grep -Fxq '/etc/sb-data/' files/lib/upgrade/keep.d/sb-native
