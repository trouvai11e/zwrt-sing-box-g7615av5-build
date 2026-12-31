#!/usr/bin/env bash
# Run the packaged generator and ZTE hotplug hook with synthetic MT7916 radios.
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
{"wlan":{
  "phy0":{"path":"pci/0000:01:00.0+1","info":{"bands":{"5G":{"he":true,"max_width":160}}}},
  "phy1":{"path":"pci/0000:01:00.0","info":{"bands":{"2G":{"he":true,"max_width":40}}}}
}}
JSON
uci() {
    qemu-aarch64 -L "$root" "$root/sbin/uci" -c "$work/config" -t "$work/delta" "$@"
}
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
detect | uci batch
check_defaults

# Re-run the device setup that follows /sbin/wifi config at boot.
sed 's|/sbin/uci|uci|g' "$root/lib/config/uci.sh" >uci.sh
sed -e '/^\. \/lib\//d; s|/sys/|sys/|g; s|/tmp/zte-|./zte-|g' \
    -e 's|/etc/config/|config/|g; s|/etc/board.json|board.json|g; s#/sbin/wifi config#detect | uci batch#' \
    "$root/etc/hotplug.d/ieee80211/09-zte-mt76-mac" >hotplug.sh
hotplug() (
    set +eu
    # shellcheck disable=SC1091
    . "$root/lib/functions.sh"
    # shellcheck disable=SC1091
    . ./uci.sh
    export LOAD_STATE='' ACTION=add DEVPATH=class/ieee80211/phy0
    # shellcheck disable=SC1091
    . ./hotplug.sh
)
hotplug
expect radio0.zte_defaults_seeded 1
expect radio1.zte_defaults_seeded 1
check_defaults
echo 'PASS both radios and APs disabled before and after MT76 hotplug'

uci batch <<'UCI'
set wireless.default_radio0.ssid='MyNetwork'
set wireless.default_radio0.key='fixture-only'
set wireless.default_radio0.encryption='sae'
delete wireless.default_radio0.disabled
delete wireless.radio0.disabled
set wireless.radio0.he_bss_color_enabled='1'
commit wireless
UCI
cp config/wireless saved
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
