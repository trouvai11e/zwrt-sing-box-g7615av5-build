#!/usr/bin/env bash
# Exercise the packaged board defaults, wifi config and hotplug on synthetic MT7916 radios.
set -euo pipefail
root=$(realpath "$1")
work=$(mktemp -d "$PWD/tmp/wireless.XXXXXXXX")
cd "$work"
mkdir -p config delta sys/class/ieee80211/{phy0,phy1} sys/devices/0000:01:00.0
touch config/wireless
printf '%s\n' 02:00:00:00:00:01 >sys/class/ieee80211/phy0/macaddress
printf '%s\n' 02:00:00:00:00:02 >sys/class/ieee80211/phy1/macaddress
printf '%s\n' 0x14c3 >sys/devices/0000:01:00.0/vendor
printf '%s\n' 0x7906 >sys/devices/0000:01:00.0/device
ln -s ../../../devices/0000:01:00.0 sys/class/ieee80211/phy0/device
cat >board.json <<'JSON'
{"model":{"id":"zte,g7615av5","name":"G7615AV5"},"network":{},"wlan":{
  "phy0":{"path":"pci/0000:01:00.0+1","info":{"bands":{"5G":{"he":true,"max_width":160}}}},
  "phy1":{"path":"pci/0000:01:00.0","info":{"bands":{"2G":{"he":true,"max_width":40}}}}
}}
JSON
uci() {
    qemu-aarch64 -L "$root" "$root/sbin/uci" -c "$work/config" -t "$work/delta" "$@"
}
jshn() {
    qemu-aarch64 -L "$root" "$root/usr/bin/jshn" "$@"
}
sed '/^\. \//d' "$root/lib/functions/uci-defaults.sh" >defaults.sh
sed '/^\. \//d' "$root/etc/board.d/99-zz-g7615-wifi" >board.sh
(
    set +eu
    # shellcheck disable=SC1091
    . "$root/lib/functions.sh"
    # shellcheck disable=SC1091
    . "$root/usr/share/libubox/jshn.sh"
    # shellcheck disable=SC1091
    . ./defaults.sh
    export CFG=board.json
    # shellcheck disable=SC1091
    . ./board.sh
)
sed -e 's|/etc/board.json|board.json|g; s|/sys/class/|sys/class/|g' \
    -e 's|uci.cursor()|uci.cursor("config", "delta")|' "$root/lib/wifi/mac80211.uc" >detect.uc
detect() {
    qemu-aarch64 -L "$root" "$root/usr/bin/ucode" -L "$root/usr/lib/ucode/*.so" detect.uc
}
expect() {
    local value
    value=$(uci -q get "wireless.$1") || value=
    [[ $value == "$2" ]] || { echo "Unexpected wireless.$1" >&2; exit 1; }
}
check_defaults() {
    local radio
    expect default_radio0.ssid ZWRT-5G
    expect default_radio1.ssid ZWRT-2.4G
    for radio in radio0 radio1; do
        expect "$radio.disabled" 1
        expect "$radio.he_bss_color_enabled" 0
        expect "default_$radio.disabled" 1
        expect "default_$radio.encryption" psk2
        expect "default_$radio.key" ''
    done
}
# The native generator must never request an open AP, even before hooks run.
detect >initial
test "$(grep -c "encryption='psk2'" initial)" = 2
if grep -q "encryption='none'" initial; then exit 1; fi

sed 's|/sbin/uci|uci|g' "$root/lib/config/uci.sh" >uci.sh
ln -s "$root/lib/wifi" drivers
sed -e '/^\. \//d; /ucode \/usr\/share\/hostap\/wifi-detect.uc/d' \
    -e 's|/etc/config/|config/|g; s|ucode /lib/wifi/mac80211.uc|detect|; s|include /lib/wifi|include drivers|' \
    "$root/sbin/wifi" >wifi.sh
load_uci() {
    set +eu
    # shellcheck disable=SC1091
    . "$root/lib/functions.sh"
    # shellcheck disable=SC1091
    . ./uci.sh
    export LOAD_STATE=''
}
wifi() (
    load_uci
    # shellcheck disable=SC1091
    . ./wifi.sh
)
wifi config
check_defaults

sed -e '/^\. \/lib\//d; s|/sys/|sys/|g; s|/tmp/zte-|./zte-|g' \
    -e 's|/etc/config/|config/|g; s|/etc/board.json|board.json|g; s#/sbin/wifi config#wifi config#' \
    "$root/etc/hotplug.d/ieee80211/09-zte-mt76-mac" >hotplug.sh
sed -e 's|/etc/board.json|board.json|g; s#/sbin/wifi config#wifi config#' \
    "$root/etc/hotplug.d/ieee80211/10-wifi-detect" >retry.sh
ubus() {
    [[ $* == 'call network.wireless retry' ]] && cp config/wireless retry
}
export ACTION=add DEVPATH=class/ieee80211/phy0
hotplug() (
    load_uci
    # shellcheck disable=SC1091
    ( . ./hotplug.sh )
    # shellcheck disable=SC1091
    . ./retry.sh
)
hotplug
cmp retry config/wireless
expect radio0.zte_defaults_seeded 1
expect radio1.zte_defaults_seeded 1
check_defaults
echo 'PASS both radios and APs disabled before and after MT76 hotplug'

# A restore can contain valid settings but lack the vendor's private seed hint.
uci batch <<'UCI'
delete wireless.radio1.zte_defaults_seeded
set wireless.default_radio0.ssid='MyNetwork'
set wireless.default_radio0.key='fixture-only'
set wireless.default_radio0.encryption='sae'
delete wireless.default_radio0.disabled
delete wireless.radio0.disabled
set wireless.radio0.he_bss_color_enabled='1'
commit wireless
UCI
hotplug
expect radio1.disabled 1
expect default_radio1.disabled 1
expect default_radio0.ssid MyNetwork
expect default_radio0.key fixture-only
expect default_radio0.encryption sae
expect radio0.disabled ''
expect default_radio0.disabled ''
cp config/wireless saved
wifi config
hotplug
detect >redetected
test ! -s redetected
cmp saved config/wireless
echo 'PASS user-enabled 5 GHz, custom security and disabled 2.4 GHz survive redetection'

# On a partial restore, only the newly detected band gets fresh defaults.
uci batch <<'UCI'
delete wireless.default_radio1
delete wireless.radio1
commit wireless
UCI
hotplug
cmp retry config/wireless
expect default_radio0.ssid MyNetwork
expect default_radio0.key fixture-only
expect radio0.disabled ''
expect default_radio0.disabled ''
expect radio0.he_bss_color_enabled 1
expect default_radio1.ssid ZWRT-2.4G
expect radio1.disabled 1
expect default_radio1.disabled 1
expect default_radio1.key ''
echo 'PASS late 2.4 GHz detection leaves the active 5 GHz network unchanged'

# A delayed 5 GHz radio can first appear in 10-wifi-detect without the ZTE hook.
uci batch <<'UCI'
delete wireless.default_radio0
delete wireless.radio0
commit wireless
UCI
(
    # shellcheck disable=SC1091
    . ./retry.sh
)
cmp retry config/wireless
check_defaults
echo 'PASS a delayed device is off before the netifd retry'
