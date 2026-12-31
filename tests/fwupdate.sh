#!/usr/bin/env bash
# Exercise the packaged ARM64 checker with synthetic GitHub data and no flashing.
set -euo pipefail
root=$(realpath "$1")
fw=${2:-$root/usr/sbin/fwupdate}
work=$(mktemp -d "$PWD/tmp/fwupdate.XXXXXXXX")
export work
repo=trouvai11e/zwrt-sing-box-g7615av5-build
printf '%s\n' zte,g7615av5 >"$work/board"
printf '%s\n' g7615av5-full-98 >"$work/tag"
printf firmware >"$work/image"
sha=$(sha256sum "$work/image" | cut -d' ' -f1)
cat >"$work/curl" <<'MOCK'
#!/bin/sh
set -eu
while [ "$1" != -o ]; do shift; done
case "$3" in
    'https://api.github.com/repos/trouvai11e/zwrt-sing-box-g7615av5-build/releases?per_page=100')
        cp "$work/releases" "$2" ;;
    'https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/releases/download/g7615av5-full-100/sysupgrade.bin')
        cp "$work/image" "$2" ;;
    *) exit 1 ;;
esac
MOCK
cat >"$work/sysupgrade" <<'MOCK'
#!/bin/sh
[ "$1" = --test ] && [ -s "$2" ] && touch "$work/checked"
MOCK
chmod +x "$work/curl" "$work/sysupgrade"
sed -e "s|/tmp/fwupdate|$work/state|g" -e "s|/tmp/sysinfo/board_name|$work/board|g" \
    -e "s|/usr/share/g7615av5/build-tag|$work/tag|g" -e "s|/sbin/sysupgrade|$work/sysupgrade|g" \
    -e "s|'curl'|'$work/curl'|g" "$fw" >"$work/check.uc"
run() { qemu-aarch64 -L "$root" "$root/usr/bin/ucode" "$work/check.uc" "$@"; }
reject() { if run "$@" >"$work/rejected" 2>&1; then echo "unexpected success $*"; exit 1; fi; }
jq -n --arg sha "sha256:$sha" --arg repo "$repo" '
  def release($id):
    "g7615av5-full-\($id)" as $tag |
    {draft:false, prerelease:false, tag_name:$tag, published_at:"2026-12-31T12:00:00Z",
     assets:[{name:"sysupgrade.bin", state:"uploaded", size:8, digest:$sha,
     browser_download_url:"https://github.com/\($repo)/releases/download/\($tag)/sysupgrade.bin"}]};
  [release(110) + {draft:true}, release(109) + {prerelease:true},
   release(108) + {tag_name:"g7615av5-sing-box-108"}, release(107) + {published_at:null},
   (release(106) | .assets[0].digest=null), (release(105) | .assets[0].name="initramfs.itb"),
   (release(104) | .assets[0].browser_download_url="https://example.invalid/sysupgrade.bin"),
   (release(103) | .assets += .assets), (release(102) | .assets[0].state="starter"),
   (release(101) | del(.draft))]' >"$work/invalid"
cp "$work/invalid" "$work/releases"
run check | jq -e '.release==null and .error==null' >/dev/null
reject download
jq --arg sha "sha256:$sha" --arg repo "$repo" '
  def full($id): .[0] | .draft=false | .tag_name="g7615av5-full-\($id)" |
    .assets[0].browser_download_url="https://github.com/\($repo)/releases/download/\(.tag_name)/sysupgrade.bin";
  . + [full(100),full(99)]' "$work/invalid" >"$work/valid"
cp "$work/valid" "$work/releases"
run check | jq -e '.update=="available" and .release.tag=="g7615av5-full-100"' >/dev/null
run download
run verify
test -f "$work/checked"
printf altered >"$work/state/firmware.bin"
reject verify
cp "$work/image" "$work/state/firmware.bin"
cp "$work/invalid" "$work/releases"
reject verify
cp "$work/valid" "$work/releases"
echo g7615av5-full-100 >"$work/tag"
run check | jq -e '.update=="current"' >/dev/null
reject download
echo g7615av5-full-101 >"$work/tag"
run check | jq -e '.update=="newer"' >/dev/null
reject download
echo zte,g7615av5-nowifi >"$work/board"
reject check
jq -e '.release==null and .error!=null' "$work/rejected" >/dev/null
echo 'PASS release channel, board, version, asset, digest, withdrawal and sysupgrade preflight'
