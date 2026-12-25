#!/bin/sh
# Builds viper-confine with the zig of doc/toolchain.md: confine/build.sh <zig> <output folder>
set -eu
zig=$(readlink -f "$1")
source=$(dirname "$(readlink -f "$0")")/confine.c
"$zig" cc -target x86_64-linux-musl -static -O2 -s -Wall -Wextra -Werror -o "$2/viper-confine" "$source"
# The program links musl and zig's compiler runtime; their licences go with it.
cp "$(dirname "$zig")/lib/libc/musl/COPYRIGHT" "$2/musl-COPYRIGHT"
cp "$(dirname "$zig")/LICENSE" "$2/zig-LICENSE"
