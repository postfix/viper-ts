import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";

export interface Tools {
  javaPath: string;
  runnerJarPath: string;
  z3Path: string;
  // verify and reproduce start the compiler of the project confined by it.
  confinePath?: string;
}

// The tests use the tools that the user approved in the host configuration.
export function hostTools(): Tools {
  const config = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  const { javaPath, runnerJarPath, z3Path, confinePath } = JSON.parse(readFileSync(join(config, "viper-ts", "config.json"), "utf8"));
  return { javaPath, runnerJarPath, z3Path, confinePath };
}

export function temporaryFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "viper-ts-backend-"));
  after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

// A stand-in for a tool: a Node program that can be started by its path.
export function script(folder: string, name: string, body: string): string {
  const path = join(folder, name);
  writeFileSync(path, `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
  return path;
}

export const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
