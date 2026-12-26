// The confinement launcher for tests: built where VIPER_TS_ZIG names a zig, or else the one of the host
// configuration. A test that needs it fails, and does not skip, where neither works.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hostConfigPath, loadHostConfig } from "../../src/toolchain.ts";

const BUILD = fileURLToPath(new URL("../../confine/build.sh", import.meta.url));

export function build(zig: string, folder: string): string {
  execFileSync(BUILD, [zig, folder], { timeout: 600_000, stdio: ["ignore", "ignore", "pipe"] });
  return join(folder, "viper-confine");
}

let found: string | undefined;

export function launcher(): string {
  if (found) return found;
  const zig = process.env.VIPER_TS_ZIG;
  if (zig) {
    const folder = mkdtempSync(join(tmpdir(), "viper-ts-launcher-"));
    process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
    return (found = build(zig, folder));
  }
  const configured = loadHostConfig(hostConfigPath({ XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, HOME: process.env.HOME })).confinePath;
  if (!configured) throw new Error("set VIPER_TS_ZIG, or confinePath in the host configuration, to test the confinement");
  return (found = configured);
}
