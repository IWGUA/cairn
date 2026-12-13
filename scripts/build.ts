#!/usr/bin/env bun
/**
 * 构建单文件二进制（内嵌 Bun 运行时），输出 dist/manifest.json。
 *
 * 用法:
 *   bun run build:binaries                 # 五个平台
 *   bun run build:binaries linux           # 只构建 target 含 "linux" 的
 *   bun run build:binaries --baseline      # 额外构建 Linux x64 baseline（无 AVX2 的老 CPU）
 */

import { mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

interface BuildTarget {
  target: string;
  file: string;
  optional?: boolean;
}

const ROOT = resolve(import.meta.dir, "..");
const DIST = join(ROOT, "dist");
const ENTRY = join(ROOT, "src", "cli.ts");

const TARGETS: BuildTarget[] = [
  { target: "bun-darwin-arm64", file: "cairn-darwin-arm64" },
  { target: "bun-darwin-x64", file: "cairn-darwin-x64" },
  { target: "bun-linux-x64", file: "cairn-linux-x64" },
  { target: "bun-linux-arm64", file: "cairn-linux-arm64" },
  { target: "bun-windows-x64", file: "cairn-windows-x64.exe" },
  { target: "bun-linux-x64-baseline", file: "cairn-linux-x64-baseline", optional: true },
];

const args = Bun.argv.slice(2);
const withBaseline = args.includes("--baseline");
const filters = args.filter((arg) => !arg.startsWith("--"));

function human(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

function sha256(file: string): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(readFileSync(file));
  return hasher.digest("hex");
}

const selected = TARGETS.filter((item) => {
  if (item.optional && !withBaseline) return false;
  if (filters.length === 0) return true;
  return filters.some((filter) => item.target.includes(filter) || item.file.includes(filter));
});

if (selected.length === 0) {
  console.error(`没有匹配的 target: ${filters.join(", ")}`);
  process.exit(1);
}

mkdirSync(DIST, { recursive: true });

const manifest = {
  bun: Bun.version,
  builtAt: new Date().toISOString(),
  entry: "src/cli.ts",
  targets: [] as Array<{ target: string; file: string; bytes: number; sha256: string }>,
};

console.log(`bun ${Bun.version} · ${selected.length} target(s) → ${DIST}`);
console.log("");

for (const item of selected) {
  const outfile = join(DIST, item.file);
  const started = performance.now();
  const proc = Bun.spawnSync({
    cmd: ["bun", "build", "--compile", `--target=${item.target}`, ENTRY, "--outfile", outfile],
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    console.error(`✗ ${item.target}`);
    console.error(proc.stderr.toString().trim());
    process.exit(1);
  }
  const bytes = statSync(outfile).size;
  const digest = sha256(outfile);
  manifest.targets.push({ target: item.target, file: item.file, bytes, sha256: digest });
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  console.log(`✓ ${item.target.padEnd(28)} ${human(bytes).padStart(9)}  ${seconds}s  ${basename(outfile)}`);
}

const manifestPath = join(DIST, "manifest.json");
if (filters.length === 0) {
  await Bun.write(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log("");
  console.log(`manifest: ${manifestPath}`);
} else {
  console.log("");
  console.log("过滤构建：dist/manifest.json 未更新（无过滤参数的全量构建才会写 manifest）");
}
