#!/usr/bin/env bash
# Installs the JDK, Z3 and the runner JAR that the proof tests need, and writes the host configuration.
# Used by ci.yml, which sets JDK_URL, JDK_SHA256 and Z3_ZIP_SHA256, and builds the JAR, which must
# have the hash that the lock file pins. With VIPER_TS_CONTAINER_ENGINE set, the configuration also
# names that container program.
set -euo pipefail

lock="$GITHUB_WORKSPACE/toolchain.lock.json"
tools="$RUNNER_TEMP/tools"
mkdir -p "$tools/jdk"
cd "$tools"
curl -fsSL -o jdk.tar.gz "$JDK_URL"
echo "$JDK_SHA256  jdk.tar.gz" | sha256sum -c -
tar -xzf jdk.tar.gz -C jdk --strip-components=1
curl -fsSL -o z3.zip "$(jq -r .tools.z3.url "$lock")"
echo "$Z3_ZIP_SHA256  z3.zip" | sha256sum -c -
mkdir z3-unpacked
unzip -q z3.zip -d z3-unpacked
mv z3-unpacked/z3-*-x64-glibc-* z3
echo "$(jq -r .tools.z3.sha256 "$lock")  z3/bin/z3" | sha256sum -c -
cp "$GITHUB_WORKSPACE/runner/target/scala-2.13/viper-ts-runner.jar" .
echo "$(jq -r .tools.runner.sha256 "$lock")  viper-ts-runner.jar" | sha256sum -c -
config="${XDG_CONFIG_HOME:-$HOME/.config}/viper-ts"
mkdir -p "$config"
engine="${VIPER_TS_CONTAINER_ENGINE:-}"
path="${engine:+$(command -v "$engine")}"
jq -n --arg tools "$tools" --arg engine "$engine" --arg path "$path" '{schemaVersion: 1, javaPath: ($tools + "/jdk/bin/java"),
  runnerJarPath: ($tools + "/viper-ts-runner.jar"), z3Path: ($tools + "/z3/bin/z3")}
  + (if $engine == "" then {} else {containerPath: $path, containerEngine: $engine} end)' > "$config/config.json"
