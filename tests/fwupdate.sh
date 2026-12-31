#!/usr/bin/env bash
# Exercise the packaged ARM64 checker with synthetic GitHub data and no flashing.
set -euo pipefail
root=$(realpath "$1")
fw=${2:-$root/usr/sbin/fwupdate}
work=$(mktemp -d "$PWD/tmp/fwupdate.XXXXXXXX")
export work root FWUPDATE="$work/run"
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
        while [ -f "$work/slow" ]; do sleep 0.1; done
        cp "$work/releases" "$2" ;;
    https://github.com/trouvai11e/zwrt-sing-box-g7615av5-build/releases/download/g7615av5-full-10[01]/sysupgrade.bin)
        cp "$work/image" "$2" ;;
    *) exit 1 ;;
esac
MOCK
cat >"$work/sysupgrade" <<'MOCK'
#!/bin/sh
case "$1" in
    --test) [ -s "$2" ] && touch "$work/checked" ;;
    -n)
        if "$FWUPDATE" download "$second" 2>"$work/concurrent"; then exit 1; fi
        cp "$2" "$work/installed" ;;
    *) exit 1 ;;
esac
MOCK
cat >"$FWUPDATE" <<'MOCK'
#!/bin/sh
exec qemu-aarch64 -L "$root" "$root/usr/bin/ucode" "$work/check.uc" "$@"
MOCK
cat >"$work/jsonfilter" <<'MOCK'
#!/bin/sh
exec jq -r "${2#@}"
MOCK
chmod +x "$work/curl" "$work/sysupgrade" "$FWUPDATE" "$work/jsonfilter"
sed -e "s|/tmp/fwupdate|$work/state|g" -e "s|/tmp/sysinfo/board_name|$work/board|g" \
    -e "s|/usr/share/g7615av5/build-tag|$work/tag|g" -e "s|/sbin/sysupgrade|$work/sysupgrade|g" \
    -e "s|'curl'|'$work/curl'|g" "$fw" >"$work/check.uc"
run() { "$FWUPDATE" "$@"; }
rpc() {
    printf '{"confirmation":"%s","keep":false}\n' "$2" |
        PATH="$work:$PATH" sh "$root/usr/libexec/rpcd/luci.fwupdate" call "$1"
}
reject() { if run "$@" >"$work/rejected" 2>&1; then echo "unexpected success $*"; exit 1; fi; }
wait_ready() {
    for _ in {1..50}; do
        if run status | jq -e --arg tag "$1" '.download.state=="ready" and .download.revision==$tag' >/dev/null; then
            return 0
        fi
        sleep 0.1
    done
    echo "download did not reach ready for $1" >&2
    return 1
}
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
first="g7615av5-full-100:8:$sha"
jq --arg sha "sha256:$sha" --arg repo "$repo" '
  def full($id): .[0] | .draft=false | .tag_name="g7615av5-full-\($id)" |
    .assets[0].browser_download_url="https://github.com/\($repo)/releases/download/\(.tag_name)/sysupgrade.bin";
  . + [full(100),full(99)]' "$work/invalid" >"$work/valid"
cp "$work/valid" "$work/releases"
run check | jq -e '.update=="available" and .release.tag=="g7615av5-full-100"' >/dev/null

run status | jq -e '.download.state=="none"' >/dev/null
touch "$work/slow"
trap 'if [ -f "$work/slow" ]; then mv "$work/slow" "$work/slow.done"; fi' EXIT
rpc download "$first" | jq -e '.download.state=="checking"' >/dev/null
rpc cancel '' | jq -e '.result==0' >/dev/null
run status | jq -e '.download.state=="none"' >/dev/null
reject download
run status | jq -e '.download.state=="failed"' >/dev/null
rpc download "$first" | jq -e '.download.state=="checking"' >/dev/null
mv "$work/slow" "$work/slow.done"
wait_ready g7615av5-full-100
run download "$first"
run status | jq -e '.download.state=="ready"' >/dev/null
echo 'PASS slow release lookup, cancellation, retry after failure and ready image reuse'

export second="g7615av5-full-101:8:$sha"
sed 's/g7615av5-full-100/g7615av5-full-101/g' "$work/valid" >"$work/releases"
run check | jq -e '.release.tag=="g7615av5-full-101"' >/dev/null
reject download "$first"
reject download
rpc download "$second" >/dev/null
wait_ready g7615av5-full-101
rpc upgrade "$first" | jq -e '.result!=0' >/dev/null
reject verify "$first"
reject upgrade "$first" -n
reject verify "g7615av5-full-101:9:$sha"
reject verify "g7615av5-full-101:8:$(printf '%064d' 0)"
test ! -e "$work/checked"
test ! -e "$work/installed"
rpc upgrade "$second" | jq -e '.result==0' >/dev/null
test -f "$work/checked"
for _ in {1..50}; do
    if cmp -s "$work/image" "$work/installed" && run download "$second" 2>/dev/null; then break; fi
    sleep 0.1
done
cmp "$work/image" "$work/installed"
echo 'PASS stale firmware confirmation rejected across sessions'

cp "$work/valid" "$work/releases"
run check >/dev/null
run download "$first"
run verify "$first"
printf altered >"$work/state/firmware.bin"
reject verify "$first"
cp "$work/image" "$work/state/firmware.bin"
cp "$work/invalid" "$work/releases"
reject verify "$first"
reject download "$first"
cp "$work/valid" "$work/releases"
echo g7615av5-full-100 >"$work/tag"
run check | jq -e '.update=="current"' >/dev/null
reject download "$first"
echo g7615av5-full-101 >"$work/tag"
run check | jq -e '.update=="newer"' >/dev/null
reject download "$first"
echo zte,g7615av5-nowifi >"$work/board"
reject check
jq -e '.release==null and .error!=null' "$work/rejected" >/dev/null
echo 'PASS release channel, board, version, asset, digest, withdrawal and sysupgrade preflight'
