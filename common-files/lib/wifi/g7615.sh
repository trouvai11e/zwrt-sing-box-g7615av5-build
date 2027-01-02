#!/bin/sh
# /sbin/wifi sources driver hooks before mac80211 creates missing sections.
DRIVERS="$DRIVERS g7615"
g7615_existing=$(
    config_load wireless
    printf ' %s ' "$CONFIG_SECTIONS"
)

g7615_disable_new_radio() (
    radio="$1" ap="default_$1"
    case "$(config_get "$radio" band)" in
        2g) ssid=ZWRT-2.4G ;;
        5g) ssid=ZWRT-5G ;;
        *) return 0 ;;
    esac

    # 09-zte-mt76-mac otherwise enables unseeded devices after detection.
    case "$g7615_existing" in
        *" $radio "*)
            [ "$(config_get "$radio" zte_defaults_seeded)" = 1 ] && return 0
            uci -q set "wireless.$radio.zte_defaults_seeded=1" && uci -q commit wireless
            return
            ;;
    esac
    [ "$(config_get "$ap" device)" = "$radio" ] || return 0
    [ "$(config_get "$ap" mode)" = ap ] || return 0
    uci -q batch <<-EOF
	set wireless.$radio.disabled=1
	set wireless.$radio.he_bss_color_enabled=0
	set wireless.$radio.zte_defaults_seeded=1
	set wireless.$ap.disabled=1
	set wireless.$ap.ssid='$ssid'
	set wireless.$ap.encryption=psk2
	set wireless.$ap.key=''
	commit wireless
	EOF
)

detect_g7615() {
    config_load wireless && config_foreach g7615_disable_new_radio wifi-device
}
