#!/usr/bin/env bash
set -euo pipefail
packages=(build-essential util-linux git curl ca-certificates gzip jq wget qemu-user file xz-utils binutils cpio device-tree-compiler u-boot-tools shellcheck)
[[ $# == 1 ]] || exit 2
case "$1" in
  full)
    packages+=(pkg-config libssl-dev cmake ninja-build unzip zstd clang lld llvm ccache bison flex gawk gettext libncurses-dev libelf-dev zlib1g-dev libgmp-dev libmpfr-dev libmpc-dev libtool libltdl-dev autoconf automake autopoint bzip2 nodejs gperf help2man intltool libglib2.0-dev libreadline-dev libyaml-dev patch rsync swig texinfo zip time squashfs-tools libgnutls28-dev g++-multilib gcc-multilib antlr3 asciidoc fastjar libpython3-dev python3-ply python3-docutils python3-pyelftools re2c scons subversion p7zip-full qemu-utils xxd xmlto uglifyjs genisoimage ecj upx-ucl ack)
    ;;
  core) command -v node >/dev/null || packages+=(nodejs) ;;
  *) exit 2 ;;
esac
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${packages[@]}"
printf 'Available CPUs: %s\n' "$(nproc)"
df -h .
free -h
rustup show active-toolchain
