#!/usr/bin/env bash
set -euo pipefail
case "$(uname -sm)" in
    'Linux x86_64') platform=linux-x64 ;;
    'Linux aarch64'|'Linux arm64') platform=linux-arm64 ;;
    *) echo "Unsupported spec host: $(uname -sm)" >&2; exit 2 ;;
esac
tool="package/binaries/$platform/rust-anything"
mkdir -p tmp
url='https://registry.npmjs.org/rust-anything/-/rust-anything-6.5.0.tgz'
hash='CmJaAdzOllWY7Hfz4nYLWD/YI5qMirliCsUigx6YcvpiK70mi10eJvkwvMNuw9vd+ynMplFt2HGy3cAp7vhXnQ=='
curl -fsSL --retry 3 --proto =https --proto-redir =https "$url" -o tmp/spec.tgz
test "$(openssl dgst -sha512 -binary tmp/spec.tgz | openssl base64 -A)" = "$hash"
tar -xzf tmp/spec.tgz -C tmp "$tool"
chmod +x "tmp/$tool"
"tmp/$tool" spec check .
