#!/bin/sh
# The build step of the launcher of the npm package: prebuilt/linux-x64/, which is not committed. It needs
# VIPER_TS_ZIG, the zig of doc/toolchain.md, and keeps only a program with the hash of toolchain.lock.json.
set -eu
root=$(dirname "$(dirname "$(readlink -f "$0")")")
out="$root/prebuilt/linux-x64"
rm -rf "$out"
if [ -z "${VIPER_TS_ZIG:-}" ]; then
  echo "viper-confine of the package is not built: set VIPER_TS_ZIG to the zig of zig 0.17.1, as doc/toolchain.md says." >&2
  exit 1
fi
mkdir -p "$out"
"$root/confine/build.sh" "$VIPER_TS_ZIG" "$out"
pinned=$(node -p 'require(process.argv[1]).tools.confine.sha256' "$root/toolchain.lock.json")
if ! echo "$pinned  $out/viper-confine" | sha256sum -c --status -; then
  rm -rf "$out"
  echo "viper-confine of this build does not have the hash of toolchain.lock.json: VIPER_TS_ZIG must be zig 0.17.1." >&2
  exit 1
fi
# The modes that the package has, whatever the umask of the build.
chmod 755 "$out/viper-confine"
chmod 644 "$out/musl-COPYRIGHT" "$out/zig-LICENSE"
