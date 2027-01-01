# Toolchain

Viper-TS runs on Linux x64 only. It does not download tools: you install them outside any project that you verify, and name them in a host configuration file. [`toolchain.lock.json`](../toolchain.lock.json) pins the versions and SHA-256 hashes. `viper-ts check-env` compares each tool with that file.

Nobody but you (and root) may be able to write to the folder where Viper-TS is installed or to the folders of the tools. Each tool is checked and then started, so a file that is replaced after the check would be started. This holds for the `viper-confine` of the package, for `confinePath` and for every other tool.

The examples install into `/opt/viper-ts`. Any other folder outside the projects you verify works: set `PREFIX` to it. Run the command blocks in this order, in one shell, from the root of a Viper-TS checkout. The first block sets `PREFIX`, which later blocks use. No block leaves you in another folder.

## Memory

A proof can use about 12 GiB of memory: a 4 GiB Java heap, and 4 GiB for each of the two Z3 processes that Silicon starts. Targets are proved one after another, so the figure does not grow with the number of targets. The replay container is limited to 512 MiB.

## Pinned tools

| Tool | Version | How it is installed |
|---|---|---|
| Node | 24.24.0 | Official Linux x64 build |
| TypeScript | 7.1.2 | `npm ci`, from `package-lock.json` |
| Java | Eclipse Temurin JDK 21.0.13.1+2 | Official Linux x64 build |
| Z3 | 4.13.3 | `z3-4.13.3-x64-glibc-2.35.zip`, which needs glibc 2.35 or later |
| Runner JAR | 0.1.0 | Not published yet; see "Runner JAR" |
| `viper-confine` | 1 | Built by `npm run build:launcher` from `confine/confine.c` with zig 0.17.1; see "Compiler confinement" |
| Replay image | `node:24.24.0-bookworm-slim` | Pulled by digest with Podman or Docker |

## Download, check and unpack

You need `git`, `curl`, `tar`, `xz`, `unzip`, `sha256sum` and `jq`.

The first two lines of the block set `PREFIX` and create the folder. Use `sudo` only when you cannot write to the parent folder of `PREFIX`; otherwise run `mkdir -p "$PREFIX/downloads" "$PREFIX/node" "$PREFIX/jdk"` instead of the `sudo install` line.

```sh
PREFIX=/opt/viper-ts
sudo install -d -o "$USER" "$PREFIX" "$PREFIX/downloads" "$PREFIX/node" "$PREFIX/jdk"

(cd "$PREFIX/downloads" &&
curl -fLO https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux-x64.tar.xz &&
curl -fLO https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jdk_x64_linux_hotspot_21.0.13.1_2.tar.gz &&
curl -fLO https://github.com/Z3Prover/z3/releases/download/z3-4.13.3/z3-4.13.3-x64-glibc-2.35.zip &&
sha256sum -c - <<'SUMS'
e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17  node-v24.24.0-linux-x64.tar.xz
bb8a93f9ae6e7a693b2b721e85dbeff26ae1a77447985a8d7afcdd9c7cf6222e  OpenJDK21U-jdk_x64_linux_hotspot_21.0.13.1_2.tar.gz
32c7377026733c9d7b33c21cd77a68f50ba682367207b031a6bfd80140a8722f  z3-4.13.3-x64-glibc-2.35.zip
SUMS
)
```

Continue only if all three lines say `OK`. The Node hash is the one in Node's `SHASUMS256.txt` for this release, and the JDK hash is the one in Adoptium's `.sha256.txt` file. The Z3 release page gives no hash: the Z3 archive hash above was computed from the download, and the next step checks the program in it against the lock file.

```sh
tar -xJf "$PREFIX/downloads/node-v24.24.0-linux-x64.tar.xz" -C "$PREFIX/node" --strip-components=1
tar -xzf "$PREFIX/downloads/OpenJDK21U-jdk_x64_linux_hotspot_21.0.13.1_2.tar.gz" -C "$PREFIX/jdk" --strip-components=1
unzip -q "$PREFIX/downloads/z3-4.13.3-x64-glibc-2.35.zip" -d "$PREFIX"
mv "$PREFIX/z3-4.13.3-x64-glibc-2.35" "$PREFIX/z3"

echo "$(jq -r .tools.node.sha256 toolchain.lock.json)  $PREFIX/node/bin/node" | sha256sum -c -
echo "$(jq -r .tools.z3.sha256 toolchain.lock.json)  $PREFIX/z3/bin/z3" | sha256sum -c -
```

The lock file hashes the whole Java folder and the whole TypeScript packages, so do not add or change files in them. `check-env` compares these two.

## Build Viper-TS

```sh
export PATH="$PREFIX/node/bin:$PATH"
npm ci
npm run build
```

`npm ci` installs TypeScript 7.1.2. Run Viper-TS with the Node from this folder, because the tool checks hash the Node program that runs it.

The compiler confinement needs `viper-confine`, which is built with zig 0.17.1:

```sh
(cd "$PREFIX/downloads" &&
  curl -fLO https://ziglang.org/download/0.17.1/zig-x86_64-linux-0.17.1.tar.xz &&
  echo "3581863e3cbcfd0fce0efc682ce7e9e93da96668a977791d356a26d2a7e9b17a  zig-x86_64-linux-0.17.1.tar.xz" | sha256sum -c -) &&
  mkdir -p "$PREFIX/zig" &&
  tar -xJf "$PREFIX/downloads/zig-x86_64-linux-0.17.1.tar.xz" -C "$PREFIX/zig" --strip-components=1

export VIPER_TS_ZIG="$PREFIX/zig/zig"
npm run build:launcher
```

It puts the program and its two licence texts into `prebuilt/linux-x64/`, which is not committed, and keeps them only when the program has the hash in `toolchain.lock.json`. Without `VIPER_TS_ZIG` it stops and says so. `npm run build` does not need zig.

To use Viper-TS as an installed command, pack the built checkout and install the package in another folder. `npm pack` runs `build:launcher` itself, so it needs `VIPER_TS_ZIG` too. `viper-ts` there runs with the `node` on `PATH`, which must be the pinned one:

```sh
VIPER_TS=$PWD
npm pack
mkdir -p "$PREFIX/viper-ts"
(cd "$PREFIX/viper-ts" && npm install --prefix . "$VIPER_TS"/viper-ts-*.tgz)
export PATH="$PREFIX/viper-ts/node_modules/.bin:$PATH"
```

`npm install` downloads the dependencies of the package. Keep `--prefix .`: without it, npm installs into a parent folder that has a `package.json` when this folder has none. The last line makes `viper-ts` a command of this shell. It works once the host configuration below is written.

## Compiler confinement

Viper-TS starts the TypeScript compiler through `viper-confine`, which allows it no network, no new process and no open file but its own streams (R-SEC-03, [design](viper-ts-confinement-design.md)). `npm run build:launcher` builds it, and the package of `npm pack` carries it in `prebuilt/linux-x64/`, so a user of the package needs no zig.

Without `confinePath` in the host configuration that program is used. `confinePath` names another one, outside the verified project, and always wins. Either is accepted only with the hash in `toolchain.lock.json`. To build one outside the checkout, run `confine/build.sh "$VIPER_TS_ZIG" <folder>` from the root of the checkout, with a folder that exists.

The program links musl and zig's compiler runtime statically, both under the MIT licence. `build.sh` puts their licence texts, `musl-COPYRIGHT` and `zig-LICENSE`, beside it: keep them with the program when you pass it on.

Viper-TS tries the confinement before the first compiler start of every `verify` and `reproduce`. Where it does not work, or there is no program or it is not executable, the run ends with `TOOL_ERROR` / `CONFINEMENT_FAILED` before the compiler starts. A `viper-confine` with another hash gives `TOOL_HASH_MISMATCH`.

To run without confinement, add `"allowUnconfinedCompiler": true` to the host configuration. This is your consent to run the compiler with all your rights. It is not an equivalent security mode: the receipt records `unconfined`. It changes nothing where confinement works.

`check-env` says in `confinement.compiler` what a run would do: `confined`, `unconfined` (by this consent) or `unavailable`, which gives `"ready":false` and exit code 3. The entry `confine` under `tools` says in `source` which program it looked at, `packaged` (of the package) or `configured` (`confinePath`), and whether that one is `ok`, `missing` or a `mismatch`. The other fields of `confinement` (`mode`, `engine`, `version`, `imageDigest`) are about the replay container. Where the tools are in order, `check-env` also starts the compiler as a run does, and gives `"ready":false` with `compilerFailure` when that fails. It starts Java with the runner JAR, and `z3 --version`, and gives `toolFailure` when one of them does not work, for example on a system whose glibc is too old for Z3.

## Runner JAR

The runner JAR is not published yet. `toolchain.lock.json` gives its version and SHA-256 and no address, so you build it yourself.

For development, build it from source with sbt 1.13.2 and the JDK above. The build needs network access. It downloads libraries, and Silicon's build downloads the Z3 Java library from `sosy-lab.org`.

```sh
(cd "$PREFIX/downloads" &&
  curl -fLO https://github.com/sbt/sbt/releases/download/v1.13.2/sbt-1.13.2.tgz &&
  echo "074d603e6ffded274e59d90e717de785c6912538b477e84f2443124eecb65025  sbt-1.13.2.tgz" | sha256sum -c - &&
  tar -xzf sbt-1.13.2.tgz -C "$PREFIX")

git submodule update --init --recursive
PATH="$PREFIX/jdk/bin:$PATH" java -version
(cd runner && PATH="$PREFIX/jdk/bin:$PATH" JAVA_HOME="$PREFIX/jdk" Z3_EXE="$PREFIX/z3/bin/z3" "$PREFIX/sbt/bin/sbt" "Compile / managedResources" test assembly) &&
  cp runner/target/scala-2.13/viper-ts-runner.jar "$PREFIX/"
```

sbt takes `java` from `PATH` and does not read `JAVA_HOME`, so both are set. `java -version` must print `Temurin-21.0.13.1+2`. A successful build also prints warnings and stack traces (`RuntimeException: boom`, `scala.MatchError`). What counts is the line `All tests passed` and the hash below.

A build with Java 21.0.13.1, from a clean checkout in which the Silicon submodule is unchanged and detached, gives a JAR whose SHA-256 is the one in `toolchain.lock.json`. The build stops with another Java version, or when the submodule is on another commit or on a branch. Check the result:

```sh
echo "$(jq -r .tools.runner.sha256 toolchain.lock.json)  $PREFIX/viper-ts-runner.jar" | sha256sum -c -
```

Two tests hold the pins to the sources: `tests/unit/pins.test.ts` builds `viper-confine` (it needs `VIPER_TS_ZIG`) and `tests/backend/pins.test.ts` builds the JAR (it needs `VIPER_TS_SBT`, the path of sbt, and removes the `target` folders under `runner/` first). Each is skipped, with the reason, without its variable.

A mismatch is an error: `check-env` reports it, and `verify` does not run that JAR. Do not edit the lock file to fit the JAR. Look for a change in the checkout or another Java, and build again.

### What the runner build checks, and what it does not

[`runner/licenses/LIBRARIES`](../runner/licenses/LIBRARIES) lists the SHA-256 of every library that goes into the JAR, and the build stops before it writes the JAR when one differs. The hashes of the Maven libraries match the `.sha1` files on Maven Central. The Z3 Java library from `sosy-lab.org` is byte-identical to `bin/com.microsoft.z3.jar` in `z3-4.16.0-x64-glibc-2.39.zip` of the official Z3 release, for which GitHub lists the archive's SHA-256.

Not pinned by any hash:

*   what sbt downloads for itself: sbt 1.13.2 and its dependencies, the Scala 2.13.18 compiler and the compiler bridge;
*   the build plugins `sbt-assembly` 2.5.0 and `sbt-buildinfo` 0.11.0, `sbt-assembly` 1.0.0 in the builds of Silicon and Silver, and their dependencies.

Their versions are fixed, their bytes are not. They run during the build and can change what goes into the JAR. The libraries themselves are different: some run code at compile time (macros), so the first task in the command above, `Compile / managedResources`, checks them before anything is compiled. Without that task the check comes only after Silver and Silicon are compiled.

The smallest change that would notice a changed download: commit a list with the SHA-256 of every JAR that a release build downloads, and compare it in `runner-release.yml` before the JAR is uploaded. That stops the release but not code that has already run. Stopping the code of sbt, the compiler and the plugins too needs these downloads checked before sbt starts, which means fetching them with a separate tool.

## Replay image

Replay needs Podman or Docker. Viper-TS starts the image with `--pull=never`, so pull it once:

```sh
podman pull "$(jq -r .replayImage toolchain.lock.json)"
podman image inspect "$(jq -r .replayImage toolchain.lock.json)" >/dev/null && echo present
```

For Docker, use `docker` in both commands. The container arguments were tried with Podman 5.4.2. CI is set up to test both programs. Proofs run without a container program; replay is then unavailable and `VIOLATION` cannot be reported.

## Podman without root: user namespaces

Podman without root needs user namespaces and a range of subordinate user and group IDs for your account. Check both:

```sh
unshare --user --map-root-user true && echo "user namespaces work"
grep "^$(id -un):" /etc/subuid /etc/subgid
podman info --format '{{.Host.Security.Rootless}}'
```

The last command prints `true` for a working setup without root.

*   **No line in `/etc/subuid` or `/etc/subgid`:** install the package that provides `newuidmap` (`uidmap` on Debian), then add a range that no other account uses, and let Podman pick it up:

    ```sh
    sudo usermod --add-subuids 100000-165535 --add-subgids 100000-165535 "$USER"
    podman system migrate
    ```

*   **`unshare` fails:** the system restricts user namespaces. On Debian, look at the settings `kernel.unprivileged_userns_clone` and `user.max_user_namespaces`. Ubuntu 23.10 and later also restrict them through AppArmor (`kernel.apparmor_restrict_unprivileged_userns`). Changing these settings affects the whole computer; follow your distribution's documentation.

## Host configuration

Write `$XDG_CONFIG_HOME/viper-ts/config.json`, or `~/.config/viper-ts/config.json` when `XDG_CONFIG_HOME` is not set:

```json
{
  "schemaVersion": 1,
  "javaPath": "/opt/viper-ts/jdk/bin/java",
  "runnerJarPath": "/opt/viper-ts/viper-ts-runner.jar",
  "z3Path": "/opt/viper-ts/z3/bin/z3",
  "containerPath": "/usr/bin/podman",
  "containerEngine": "podman"
}
```

Replace `/opt/viper-ts` in these paths by your `PREFIX`, written out: variables and `~` are not expanded. All paths are absolute and outside the verified project, and do not pass through it by a link. An empty `XDG_CONFIG_HOME` counts as not set. A relative one, or neither it nor `HOME`, gives `INVALID_HOST_CONFIG`. `javaPath` must lead to `bin/java` in the Java folder. The optional `confinePath` names a `viper-confine` other than the one of the package; see "Compiler confinement". `containerPath` and `containerEngine` (`podman` or `docker`) go together; leave out both when you have no container program.

Then check everything. Use the first command from a checkout, and the second when you installed the package:

```sh
node dist/cli.js check-env
viper-ts check-env
```

With the setup above, it prints `"ready":true`, `"replay":"available"` and `"state":"ok"` for each tool, and exits with code 0.

## Replay tests

The replay tests use Podman. `VIPER_TS_CONTAINER_ENGINE` (`podman` or `docker`) and `VIPER_TS_CONTAINER_PATH` choose another container program for them. CI installs the proof tools with [`.github/install-tools.sh`](../.github/install-tools.sh), which reads `VIPER_TS_CONTAINER_ENGINE` too. The commands of Viper-TS do not read these variables.

## Changing a pinned version

If a pinned version does not work, choose another one, run all M0 checks again, update `toolchain.lock.json` and record the reason here. `package.json` repeats the Node version (`engines`) and the TypeScript version (the `typescript` dependency), and `package-lock.json` follows from it. The CI workflow repeats the SHA-256 of the Node, JDK, sbt, Z3 and zig archives, and the release workflow those of the JDK, sbt and Z3 archives. Change all of them in the same commit. A change of `confine/confine.c` or of the zig version changes the hash of `viper-confine` in `toolchain.lock.json`. For a new library version, change `runner/licenses/LIBRARIES` and its license texts.
