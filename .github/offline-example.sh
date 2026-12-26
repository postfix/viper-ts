#!/usr/bin/env bash
# Runs the example of doc/support.md from the package of `npm pack`, installed outside the checkout, without
# network: check-env, then verify and reproduce for the true function and for `return x;`.
#
#   .github/offline-example.sh <new work folder outside the checkout> <podman|docker>...
#
# The configurations that it writes have no confinePath, so the compiler is confined by the launcher of the
# installed package.
# It needs the host configuration of the real tools, the pinned Node on PATH, VIPER_TS_ZIG, `npm ci` done,
# and the replay image of each engine. It uploads nothing. The files of the example are the code blocks of doc/support.md.
#
# The commands run in a network namespace of their own, as the user who started the script, so that rootless
# Podman knows itself, and in a mount namespace that hides the socket of systemd-resolved: names resolve
# through it also where there is no network. VIPER_TS_ISOLATE replaces the command that makes the network
# namespace; it must give root in it, or in a user namespace. The default needs sudo.
# VIPER_TS_CONTAINER_PATH names another program in place of the engine found on PATH.
# Without sudo, VIPER_TS_ISOLATE="podman unshare unshare --net --" works for Podman. There the program to name
# is a script that sets _CONTAINERS_USERNS_CONFIGURED=done and _CONTAINERS_ROOTLESS_UID and _GID to yours
# and runs podman: Viper-TS clears these variables, and Podman would take itself for root.
set -euo pipefail

if [ "${1:-}" != --inside ]; then
  repository=$(cd "$(dirname "$0")/.." && pwd)
  # Without an engine nothing would be checked.
  if [ $# -lt 2 ]; then echo "usage: $0 <new work folder> <podman|docker>..." >&2; exit 1; fi
  for engine in "${@:2}"; do
    case "$engine" in podman | docker) ;; *) echo "unknown engine: $engine: podman or docker" >&2; exit 1 ;; esac
    if [ -z "${VIPER_TS_CONTAINER_PATH:-}" ] && [ -z "$(command -v "$engine")" ]; then
      echo "$engine is not on PATH" >&2
      exit 1
    fi
  done
  work=$(mkdir "$1" && cd "$1" && pwd)
  shift
  case "$work/" in "$repository"/*) echo "the work folder is inside the checkout" >&2; exit 1 ;; esac

  # What needs the network is done before it is cut: the package and its dependencies.
  # `npm pack` builds the launcher of the package first (prepack).
  (cd "$repository" && npm run build && npm pack --pack-destination "$work")
  mkdir "$work/install" "$work/project" "$work/project/src"
  (cd "$work/install" && npm install --prefix . --no-audit --no-fund "$work"/viper-ts-*.tgz)

  # The blocks of "## Example", in their order: the source, the contract, tsconfig.json, the installation
  # of TypeScript in the project, and the command.
  node - "$repository/doc/support.md" "$work" <<'NODE'
const { readFileSync, writeFileSync } = require("node:fs");
const [document, work] = process.argv.slice(2);
const section = readFileSync(document, "utf8").split("\n## Example\n")[1].split("\n### ")[0];
const blocks = [...section.matchAll(/^```(\w*)\n([\s\S]*?)^```$/gm)];
if (blocks.map((found) => found[1]).join() !== "ts,json,json,sh,sh") throw new Error("the example of doc/support.md has other code blocks");
const files = ["project/src/abs.ts", "project/contracts.json", "project/tsconfig.json", "typescript.sh", "verify.sh"];
for (const [i, file] of files.entries()) writeFileSync(`${work}/${file}`, blocks[i][2]);
NODE
  (cd "$work/project" && bash -e "$work/typescript.sh")

  # Only the words of a command that the caller gives are split: PATH and HOME can have spaces.
  if [ -n "${VIPER_TS_ISOLATE+set}" ]; then
    read -r -a isolate <<<"$VIPER_TS_ISOLATE"
    user=()
  else
    isolate=(sudo --preserve-env unshare --net --)
    user=(setpriv "--reuid=$(id -u)" "--regid=$(id -g)" --init-groups env "PATH=$PATH" "HOME=$HOME")
  fi
  # As root, before the user is taken: a folder of its own over the socket, seen by these commands only.
  hide=(unshare --mount -- sh -c 'if [ -d /run/systemd/resolve ]; then mount -t tmpfs tmpfs /run/systemd/resolve || exit; fi; exec "$@"' sh)
  exec "${isolate[@]}" "${hide[@]}" "${user[@]}" bash "$repository/.github/offline-example.sh" --inside "$work" "$@"
fi

work=$2
shift 2

# No other interface than loopback, a connection to an address outside fails, and so does a name lookup.
interfaces=$(awk -F: 'NR > 2 { gsub(/ /, "", $1); print $1 }' /proc/net/dev)
if [ "$interfaces" != lo ]; then echo "there is a network: $interfaces" >&2; exit 1; fi
if timeout 10 bash -c 'exec 3<>/dev/tcp/1.1.1.1/443' 2>/dev/null; then echo "a connection works" >&2; exit 1; fi
if timeout 10 getent hosts github.com >/dev/null; then echo "a name lookup works" >&2; exit 1; fi

# expect <exit code> <key=value,...> <command>: the command ends with that code and prints these values.
expect() {
  local code=$1 want=$2 got=0
  shift 2
  "$@" >"$work/output.json" || got=$?
  cat "$work/output.json"
  if [ "$got" != "$code" ]; then echo "exit code $got, not $code: $*" >&2; exit 1; fi
  node -e '
    const [file, want] = process.argv.slice(1);
    const printed = JSON.parse(require("node:fs").readFileSync(file, "utf8"));
    for (const pair of want.split(",")) {
      const [key, value] = pair.split("=");
      if (String(printed[key]) !== value) { console.error(`${key} is ${printed[key]}, not ${value}`); process.exit(1); }
    }' "$work/output.json" "$want"
}

host="${XDG_CONFIG_HOME:-$HOME/.config}/viper-ts/config.json"
export PATH="$work/install/node_modules/.bin:$PATH"
cp "$work/project/src/abs.ts" "$work/abs.ts"
for engine in "$@"; do
  echo "== $engine"
  mkdir -p "$work/config-$engine/viper-ts"
  path=${VIPER_TS_CONTAINER_PATH:-$(command -v "$engine")}
  node -e '
    const { readFileSync, writeFileSync } = require("node:fs");
    const [from, to, containerPath, containerEngine] = process.argv.slice(1);
    writeFileSync(to, JSON.stringify({ ...JSON.parse(readFileSync(from, "utf8")), confinePath: undefined, containerPath, containerEngine }));
  ' "$host" "$work/config-$engine/viper-ts/config.json" "$path" "$engine"
  (
    export XDG_CONFIG_HOME="$work/config-$engine"
    cd "$work/project"
    expect 0 ready=true,replay=available viper-ts check-env
    node -e '
      const { tools } = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
      const { state, source } = tools.find((tool) => tool.name === "confine");
      if (state !== "ok" || source !== "packaged") throw new Error(`the launcher is ${source}: ${state}`);' "$work/output.json"

    cp "$work/abs.ts" src/abs.ts
    rm -rf verification
    expect 0 status=PROVED bash "$work/verify.sh"
    expect 0 result=match viper-ts reproduce --bundle ./verification/run

    sed -i 's/return x < 0n ? -x : x;/return x;/' src/abs.ts
    rm -rf verification
    expect 1 status=VIOLATION bash "$work/verify.sh"
    expect 0 result=match viper-ts reproduce --bundle ./verification/run
  )
done
echo "the example ran without network with: $*"
