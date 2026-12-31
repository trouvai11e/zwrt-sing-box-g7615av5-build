#!/usr/bin/env bash
set -euo pipefail
mkdir -p tmp
url='https://registry.npmjs.org/rust-anything/-/rust-anything-6.5.0.tgz'
hash='CmJaAdzOllWY7Hfz4nYLWD/YI5qMirliCsUigx6YcvpiK70mi10eJvkwvMNuw9vd+ynMplFt2HGy3cAp7vhXnQ=='
curl -fsSL --retry 3 "$url" -o tmp/spec.tgz
test "$(openssl dgst -sha512 -binary tmp/spec.tgz | openssl base64 -A)" = "$hash"
tar -xzf tmp/spec.tgz -C tmp package/binaries/linux-x64/rust-anything
chmod +x tmp/package/binaries/linux-x64/rust-anything
tmp/package/binaries/linux-x64/rust-anything spec check .
