#!/bin/sh
set -eu
mkdir -p tmp
work=$(mktemp -d "$PWD/tmp/version.XXXXXXXX")
trap 'rm -f "$work/qemu-aarch64"; rmdir "$work"' EXIT
cat >"$work/qemu-aarch64" <<'MOCK'
#!/bin/sh
case "$2" in
    version) printf 'sing-box version %s\nlinux/arm64\n' "$reported" ;;
    api) exit 0 ;;
    check) exit 42 ;;
esac
MOCK
chmod +x "$work/qemu-aarch64"
expected=1.14.14-zxsec-1234567890ab
probe() {
    status=0
    reported=$1 PATH="$work:$PATH" sh tests/smoke-zxsec.sh /bin/true "$expected" || status=$?
    [ "$status" -eq "$2" ] || { echo "expected exit $2, got $status" >&2; exit 1; }
}
probe "$expected" 42
probe 1.14.13-zxsec-1234567890ab 1
probe 1.14.14-zxsec-1234567890ac 1
probe "${expected}0" 1
probe 1x14x14-zxsec-1234567890ab 1
echo 'PASS exact sing-box smoke version'
