// R-SEC-01 of the spec: what Viper-TS runs on the host evaluates no text as code and downloads nothing.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SOURCES = fileURLToPath(new URL("../../src", import.meta.url));
const FORBIDDEN = /\beval\s*\(|\bnew Function\b|["']node:(vm|http|https|http2|net|tls|dns|dgram)["']|\bfetch\s*\(|\brequire\s*\(|\bnpm (install|ci|exec)\b/;

test("no file of src evaluates text as code, loads a module by require, or can download", () => {
  const files = readdirSync(SOURCES, { recursive: true, encoding: "utf8" }).filter((file) => /\.m?ts$|\.mjs$/.test(file));
  assert.ok(files.length > 20);
  assert.deepEqual(files.filter((file) => FORBIDDEN.test(readFileSync(join(SOURCES, file), "utf8"))), []);
});
