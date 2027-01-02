#!/usr/bin/env bash
set -euo pipefail
cd "$1"
printf '/dts-v1/; / { compatible = "zte,g7615av5"; };\n' | dtc -o board.dtb
mkdir -p sbin etc/uci-defaults etc/board.d lib/wifi bin
touch sbin/sysupgrade etc/uci-defaults/99-zte-onu-network bin/busybox
touch etc/board.d/99-zz-g7615-wifi lib/wifi/g7615.sh
find sbin etc bin lib | cpio -o -H newc | xz > rescue.xz
cat >image.its <<'EOF'
/dts-v1/;
/ {
    description = "G7615AV5 fixture";
    images {
        linux { type = "kernel"; data = [01]; };
        board { type = "flat_dt"; data = /incbin/("board.dtb"); };
        initrd { type = "ramdisk"; data = /incbin/("rescue.xz"); };
    };
    configurations {
        default = "boot";
        boot { kernel = "linux"; fdt = "board"; ramdisk = "initrd"; };
    };
};
EOF
mkimage -f image.its rescue.itb
cp rescue.itb upgrade.itb
fdtput -d upgrade.itb /configurations/boot ramdisk
fdtput -r upgrade.itb /images/initrd
