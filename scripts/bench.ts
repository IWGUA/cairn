/**
 * A10 规模基准：生成 N 个节点，测量加载 / 建图 / 检索。
 * 用法: bun run bench [--nodes 10000] [--keep]
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Graph } from "../src/graph.ts";
import { searchNodes } from "../src/search.ts";
import { Store } from "../src/store.ts";

function argValue(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] ?? fallback : fallback;
}

const count = Number(argValue("--nodes", "10000"));
const keep = process.argv.includes("--keep");
if (!Number.isInteger(count) || count <= 0) {
  console.error(`--nodes 需要正整数，收到 ${count}`);
  process.exit(1);
}

const root = mkdtempSync(join(tmpdir(), "cairn-bench-"));
const dataDir = join(root, ".cairn");
const nodesDir = join(dataDir, "nodes");
mkdirSync(nodesDir, { recursive: true });
writeFileSync(
  join(dataDir, "config.json"),
  `${JSON.stringify({ version: 1, name: "bench", conditions: { runner: "small", jobs: "2" } }, null, 2)}\n`,
);

const generateStart = performance.now();
for (let index = 0; index < count; index++) {
  const id = `exp-260101-${String(index).padStart(5, "0")}`;
  const content = [
    "---",
    `id: ${id}`,
    "kind: experiment",
    `title: 合成实验 ${index}`,
    "conditions:",
    "  - runner=small",
    "  - jobs=2",
    "verdict: open",
    "date: 2026-01-01",
    "---",
    `# 合成实验 ${index}`,
    "",
    `用于规模基准的第 ${index} 条记录。`,
    "",
  ].join("\n");
  writeFileSync(join(nodesDir, `${id}.md`), content);
}
const generateMs = performance.now() - generateStart;

const coldStart = performance.now();
const first = Store.open(root);
const coldLoadMs = performance.now() - coldStart;

const warmStart = performance.now();
const second = Store.open(root);
const warmLoadMs = performance.now() - warmStart;

const graphStart = performance.now();
const graph = new Graph(second);
const graphMs = performance.now() - graphStart;

const searchStart = performance.now();
const matches = searchNodes(graph.nodes.values(), ["合成实验", "9999"]);
const searchMs = performance.now() - searchStart;

const format = (value: number) => `${value.toFixed(1)}ms`;
console.log(`cairn bench · ${count} 节点`);
console.log(`  生成文件: ${format(generateMs)}`);
console.log(`  首次加载: ${format(coldLoadMs)}（含读盘 + 解析，${first.nodes.size} 节点）`);
console.log(`  二次加载: ${format(warmLoadMs)}（OS 缓存热）`);
console.log(`  建图:     ${format(graphMs)}`);
console.log(`  检索:     ${format(searchMs)}（命中 ${matches.length}）`);
console.log("");
console.log(`  A10 判据: 加载 < 200ms → ${warmLoadMs < 200 ? "PASS" : "FAIL"}；检索 < 50ms → ${searchMs < 50 ? "PASS" : "FAIL"}`);

if (!keep) rmSync(root, { recursive: true, force: true });
else console.log(`  保留目录: ${root}`);

if (warmLoadMs >= 200 || searchMs >= 50) process.exitCode = 1;
